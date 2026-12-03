//! Public Router directory. Operator policy, identity pins and probe observations
//! are local to this Router and never share the business database connection.
mod api;
mod protocol;
mod storage;
#[cfg(test)]
mod tests;
mod transport;
mod worker;

pub use api::{legacy_regions, router};
pub use protocol::VERSION;
pub use worker::run;

use crate::{config::Config, error::AppError};
use anyhow::Result;
use ed25519_dalek::SigningKey;
use protocol::{Exchange, Proof, Rotation, Withdrawal};
use rand::{rngs::OsRng, seq::SliceRandom};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::{
    Arc, Mutex, RwLock,
    atomic::{AtomicI64, Ordering},
};

pub const SEEDS: [&str; 2] = ["https://sgptokenswitch.cc", "https://ustokenswitch.cc"];
// Local branding and display order for origins that have already been discovered.
const OFFICIAL_SITES: [(&str, &str); 5] = [
    ("https://freetokenswitch.cc", "free"),
    ("https://jptokenswitch.cc", "japan"),
    ("https://sgptokenswitch.cc", "singapore"),
    ("https://hktokenswitch.cc", "hongkong"),
    ("https://ustokenswitch.cc", "usa"),
];
const TTL: i64 = 300;
const RETAIN: i64 = 7 * 86400;
const MAX_PEERS: usize = 128;
const MAX_RETIRED: usize = 1024;
const MAX_HINTS: usize = 16;
const MAX_PENDING: usize = 64;

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}
fn official_index(origin: &str) -> Option<usize> {
    OFFICIAL_SITES.iter().position(|(site, _)| *site == origin)
}
fn official_name(origin: &str) -> Option<&'static str> {
    official_index(origin).map(|index| OFFICIAL_SITES[index].1)
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Off,
    Browse,
    Public,
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    mode: Mode,
    name: String,
    extra_seeds: Vec<String>,
    blocked_origins: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Local {
    secret: [u8; 32],
    revision: u64,
    settings: Settings,
    rotations: Vec<Rotation>,
    withdrawal: Option<Withdrawal>,
}
impl Local {
    fn key(&self) -> SigningKey {
        SigningKey::from_bytes(&self.secret)
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Peer {
    source: String,
    since: i64,
    last_attempt: i64,
    next_probe: i64,
    last_verified: i64,
    failures: u32,
    ready: bool,
    name: String,
    public_key: Option<String>,
    revision: u64,
    conflicting_key: Option<String>,
    withdrawal: Option<Withdrawal>,
    error: Option<String>,
}

impl Peer {
    fn new(source: &str, time: i64) -> Self {
        Self {
            source: source.into(),
            since: time,
            last_attempt: 0,
            next_probe: 0,
            last_verified: 0,
            failures: 0,
            ready: false,
            name: String::new(),
            public_key: None,
            revision: 0,
            conflicting_key: None,
            withdrawal: None,
            error: None,
        }
    }
    fn require_new_probe(&mut self, time: i64) {
        self.since = time;
        self.last_attempt = 0;
        self.next_probe = 0;
        self.last_verified = 0;
        self.failures = 0;
        self.ready = false;
        self.error = None;
    }

    fn is_from_static_list(&self) -> bool {
        self.source == "legacy"
    }

    fn active(&self, origin: &str, time: i64) -> bool {
        self.ready
            && !self.is_from_static_list()
            && (self.public_key.is_some() || SEEDS.contains(&origin))
            && self.conflicting_key.is_none()
            && self.withdrawal.is_none()
            && self.failures < 3
            && self.last_verified > 0
            && (0..TTL).contains(&time.saturating_sub(self.last_verified))
    }

    fn probe_due(&self, time: i64) -> bool {
        !self.is_from_static_list() && (self.next_probe <= time || self.last_attempt > time)
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct RetiredPin {
    public_key: String,
    revision: u64,
    withdrawal: Option<Withdrawal>,
    retired_at: i64,
}

#[derive(Clone)]
struct Disk {
    owner: Local,
    peers: BTreeMap<String, Peer>,
    retired: BTreeMap<String, RetiredPin>,
}

impl Disk {
    // Run before serving a saved directory, and at the beginning of each discovery cycle.
    fn prune_peers(&mut self, time: i64) -> bool {
        let previous_count = self.peers.len();
        let mut changed = false;
        self.peers.retain(|origin, peer| {
            let seed = SEEDS.contains(&origin.as_str());
            let operator = self.owner.settings.extra_seeds.contains(origin);
            let recent = time.saturating_sub(peer.last_verified.max(peer.since)) < RETAIN;
            let keep = seed
                || operator
                || peer.conflicting_key.is_some()
                || (!peer.is_from_static_list() && recent);
            if !keep {
                if let Some(public_key) = &peer.public_key {
                    self.retired.insert(
                        origin.clone(),
                        RetiredPin {
                            public_key: public_key.clone(),
                            revision: peer.revision,
                            withdrawal: peer.withdrawal.clone(),
                            retired_at: time,
                        },
                    );
                }
                return false;
            }
            if peer.is_from_static_list() && (seed || operator) {
                peer.source = if seed { "seed" } else { "operator" }.into();
                peer.require_new_probe(time);
                changed = true;
            } else if !seed && peer.public_key.is_none() && peer.last_verified > 0 {
                // Older binaries also accepted health-only evidence for non-seed official sites.
                peer.require_new_probe(time);
                changed = true;
            }
            true
        });
        while self.retired.len() > MAX_RETIRED {
            let oldest = self
                .retired
                .iter()
                .min_by_key(|(_, pin)| pin.retired_at)
                .unwrap()
                .0
                .clone();
            self.retired.remove(&oldest);
        }
        changed || previous_count != self.peers.len()
    }

    fn key_bound_elsewhere(&self, origin: &str, key: &str) -> bool {
        key == protocol::public_key(&self.owner.key())
            || self
                .peers
                .iter()
                .any(|(o, p)| o != origin && p.public_key.as_deref() == Some(key))
            || self
                .retired
                .iter()
                .any(|(o, p)| o != origin && p.public_key == key)
    }

    fn expects_exit(&self, exit: &Withdrawal) -> bool {
        let pin = if let Some(p) = self.peers.get(&exit.origin) {
            p.public_key.as_ref().map(|k| (k, p.revision))
        } else {
            self.retired
                .get(&exit.origin)
                .map(|p| (&p.public_key, p.revision))
        };
        pin.is_some_and(|(key, revision)| key == &exit.public_key && exit.revision > revision)
    }

    fn accept_exit(&mut self, exit: &Withdrawal, time: i64) -> bool {
        if !self.expects_exit(exit) || !exit.valid(time) {
            return false;
        }
        if let Some(p) = self.peers.get_mut(&exit.origin) {
            p.revision = exit.revision;
            p.withdrawal = Some(exit.clone());
            p.ready = false;
            p.next_probe = time + TTL;
            p.error = Some("withdrawn".into());
        } else if let Some(p) = self.retired.get_mut(&exit.origin) {
            p.revision = exit.revision;
            p.withdrawal = Some(exit.clone());
            p.retired_at = time;
        }
        true
    }
}

#[derive(Default)]
struct Admission {
    hints: BTreeMap<String, String>,
    // Fixed windows and a hard ceiling also bound memory for unknown sources.
    ips: HashMap<IpAddr, u16>,
    minute: i64,
    requests: usize,
}

pub struct Federation {
    origin: String,
    hostname: String,
    public_origin: bool,
    dns_valid_until: AtomicI64,
    path: PathBuf,
    disk: RwLock<Disk>,
    writer: Mutex<()>,
    admission: Mutex<Admission>,
    wake: tokio::sync::Notify,
    load_error: Option<String>,
}

impl std::fmt::Debug for Federation {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Federation")
            .field("origin", &self.origin)
            .finish_non_exhaustive()
    }
}

impl Federation {
    pub fn open(config: &Config) -> Arc<Self> {
        Self::initialize(config, true)
    }

    #[cfg(test)]
    pub(crate) fn for_tests(config: &Config) -> Arc<Self> {
        Self::initialize(config, false)
    }

    fn initialize(config: &Config, persist: bool) -> Arc<Self> {
        let raw = config.web_origin();
        let canonical = transport::origin(&raw)
            .ok()
            .filter(|_| !config.use_localhost);
        let origin = canonical.clone().unwrap_or_else(|| {
            url::Url::parse(&raw)
                .ok()
                .map(|url| url.origin().ascii_serialization())
                .unwrap_or(raw)
        });
        let hostname = config.router_id();
        // The public origin owns its key and sequence. Changing the Router domain creates a separate identity.
        let site = hex::encode(Sha256::digest(origin.as_bytes()));
        let path = config
            .data_dir
            .join("federation-v1")
            .join(site)
            .join("identity.json");
        let fresh = || Disk {
            owner: Local {
                secret: SigningKey::generate(&mut OsRng).to_bytes(),
                revision: 1,
                settings: Settings {
                    mode: if canonical.is_some() {
                        Mode::Public
                    } else {
                        Mode::Off
                    },
                    name: String::new(),
                    extra_seeds: vec![],
                    blocked_origins: vec![],
                },
                rotations: vec![],
                withdrawal: None,
            },
            peers: BTreeMap::new(),
            retired: BTreeMap::new(),
        };
        let loaded = if persist {
            storage::load(&path, fresh)
        } else {
            Ok(fresh())
        };
        let (disk, load_error) = match loaded {
            Ok(disk) => (disk, None),
            Err(e) => {
                tracing::error!(error=%e, "federation disabled; existing identity file preserved");
                let mut disk = fresh();
                if let Ok(owner) = storage::read_owner(&path) {
                    disk.owner = owner;
                }

                (disk, Some(e.to_string()))
            }
        };
        Arc::new(Self {
            origin,
            hostname,
            public_origin: canonical.is_some(),
            dns_valid_until: AtomicI64::new(0),
            path,
            disk: RwLock::new(disk),
            writer: Mutex::new(()),
            admission: Mutex::new(Admission::default()),
            wake: Default::default(),
            load_error,
        })
    }

    fn mode(&self, local: &Local) -> Mode {
        if self.public_origin && self.load_error.is_none() {
            local.settings.mode
        } else {
            Mode::Off
        }
    }
    fn public_dns(&self, time: i64) -> bool {
        self.dns_valid_until.load(Ordering::Relaxed) > time
    }
    fn name(&self, local: &Local) -> String {
        if !local.settings.name.is_empty() {
            return local.settings.name.clone();
        }
        official_name(&self.origin).unwrap_or(&self.hostname).into()
    }
    pub fn local_name(&self) -> String {
        self.name(&self.disk.read().unwrap().owner)
    }

    // The blocking task owns the full durable transaction, including publication.
    // Cancelling an HTTP request cannot leave memory behind the renamed file.
    async fn change<F>(self: &Arc<Self>, edit: F) -> Result<(), AppError>
    where
        F: FnOnce(&mut Disk) -> Result<bool, AppError> + Send + 'static,
    {
        if self.load_error.is_some() {
            return Err(AppError::ServiceUnavailable(
                "federation storage unavailable".into(),
            ));
        }
        let this = self.clone();
        tokio::task::spawn_blocking(move || {
            let _writer = this.writer.lock().unwrap();
            let mut next = this.disk.read().unwrap().clone();
            let previous_revision = next.owner.revision;
            if edit(&mut next)? {
                if let Err(error) = storage::save(&this.path, previous_revision, &next) {
                    // A directory fsync can fail after rename has already made the
                    // new generation visible. Observe the same commit as a restart.
                    if let Ok(committed) = storage::read_committed(&this.path) {
                        *this.disk.write().unwrap() = committed;
                    }
                    return Err(AppError::Internal(error.to_string()));
                }
                *this.disk.write().unwrap() = next;
            }
            Ok(())
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
    }

    fn exchange(&self, disk: &Disk, time: i64) -> Exchange {
        let mut peers: Vec<_> = disk
            .peers
            .iter()
            .filter(|(o, p)| {
                p.active(o, time)
                    && p.public_key.is_some()
                    && !disk.owner.settings.blocked_origins.contains(o)
            })
            .collect();
        peers.shuffle(&mut rand::thread_rng());
        let mut origins: Vec<_> = peers
            .iter()
            .take(MAX_HINTS / 2)
            .map(|(o, _)| (*o).clone())
            .collect();
        peers.sort_by_key(|(_, p)| std::cmp::Reverse(p.since));
        for (o, _) in peers {
            if origins.len() >= MAX_HINTS {
                break;
            }
            if !origins.contains(o) {
                origins.push(o.clone());
            }
        }
        let mut exits: Vec<_> = disk
            .peers
            .iter()
            .map(|(o, p)| (o, &p.withdrawal))
            .chain(disk.retired.iter().map(|(o, p)| (o, &p.withdrawal)))
            .filter(|(o, _)| !disk.owner.settings.blocked_origins.contains(o))
            .filter_map(|(_, exit)| exit.as_ref())
            .filter(|e| e.fresh(time))
            .cloned()
            .collect();
        exits.shuffle(&mut rand::thread_rng());
        exits.truncate(MAX_HINTS);
        Exchange {
            origins,
            withdrawals: exits,
        }
    }

    fn admit(&self, ip: IpAddr, time: i64) -> Result<(), AppError> {
        let mut queue = self.admission.lock().unwrap();
        if queue.minute != time / 60 {
            queue.minute = time / 60;
            queue.requests = 0;
            queue.ips.clear();
        }
        if queue.requests >= 1200 || queue.ips.get(&ip).copied().unwrap_or(0) >= 40 {
            return Err(AppError::RateLimited {
                message: "discovery rate limited".into(),
                retry_after_secs: 60,
            });
        }
        queue.requests += 1;
        *queue.ips.entry(ip).or_default() += 1;
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    peer_id: String,
    origin: String,
    name: String,
    official: bool,
    is_self: bool,
    listed: bool,
    valid_until: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Directory {
    version: u8,
    generated_at: i64,
    regions: Vec<Entry>,
}

impl Federation {
    fn directory(&self, time: i64, ready: bool) -> Directory {
        let disk = self.disk.read().unwrap();
        let local = &disk.owner;
        let mode = self.mode(local);
        let mut regions = vec![Entry {
            peer_id: protocol::peer_id(&protocol::public_key(&local.key())),
            origin: self.origin.clone(),
            name: self.name(local),
            is_self: true,
            official: official_name(&self.origin).is_some(),
            listed: mode == Mode::Public && self.public_dns(time) && ready,
            valid_until: time + TTL,
        }];
        if mode != Mode::Off {
            for (origin, p) in &disk.peers {
                if !p.active(origin, time)
                    || origin == &self.origin
                    || local.settings.blocked_origins.contains(origin)
                {
                    continue;
                }
                let official = official_name(origin);
                regions.push(Entry {
                    peer_id: p
                        .public_key
                        .as_deref()
                        .map(protocol::peer_id)
                        .unwrap_or_else(|| format!("legacy:{origin}")),
                    origin: origin.clone(),
                    name: official.unwrap_or(&p.name).into(),
                    official: official.is_some(),
                    is_self: false,
                    listed: true,
                    valid_until: p.last_verified + TTL,
                });
            }
        }
        regions.sort_by_cached_key(|e| {
            (
                official_index(&e.origin).unwrap_or(usize::MAX),
                e.origin.clone(),
            )
        });
        Directory {
            version: protocol::VERSION,
            generated_at: time,
            regions,
        }
    }
}
