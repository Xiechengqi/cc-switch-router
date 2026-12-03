use super::*;
use crate::ServerState;
use anyhow::Result;
use futures_util::{StreamExt, stream};
use protocol::{Notice, Proof};
use rand::Rng;
use std::time::Duration;

const PROBE_BATCH: usize = 24;
const CONCURRENCY: usize = 8;

pub(super) enum Observation {
    Signed(Proof),
    LegacySeed,
    Unavailable(&'static str),
}

async fn probe(base: &str, unpinned: bool) -> Observation {
    let Ok(client) = transport::client(base).await else {
        return Observation::Unavailable("dns_or_address");
    };
    let challenge = uuid::Uuid::new_v4().simple().to_string();
    let result = client
        .get(format!("{base}/v1/federation/self.json"))
        .query(&[("challenge", &challenge)])
        .send()
        .await;
    let Ok(response) = result else {
        return Observation::Unavailable("connection");
    };
    if unpinned && SEEDS.contains(&base) && response.status() == reqwest::StatusCode::NOT_FOUND {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Health {
            ok: bool,
            database: Db,
            federation_version: Option<u8>,
        }
        #[derive(Deserialize)]
        struct Db {
            available: bool,
        }
        if let Ok(resp) = client.get(format!("{base}/v1/healthz")).send().await
            && let Ok(health) = transport::json::<Health>(resp).await
            && health.ok
            && health.database.available
            && health.federation_version.is_none()
        {
            return Observation::LegacySeed;
        }
        return Observation::Unavailable("legacy_unavailable");
    }
    if response.status() == reqwest::StatusCode::GONE {
        return Observation::Unavailable("not_participating");
    }
    if let Ok(proof) = transport::json::<Proof>(response).await
        && proof.check(base, &challenge, now()).is_ok()
    {
        return Observation::Signed(proof);
    }
    Observation::Unavailable("invalid_response")
}

pub(super) fn apply(disk: &mut Disk, origin: &str, observation: Observation, time: i64) {
    let duplicate = match &observation {
        Observation::Signed(p) => disk.key_bound_elsewhere(origin, &p.public_key),
        _ => false,
    };
    let Some(p) = disk.peers.get_mut(origin) else {
        return;
    };
    // An in-flight failure or legacy probe must not revive an identity withdrawn meanwhile.
    p.last_attempt = time;
    let failure = match observation {
        Observation::Signed(proof) => {
            if duplicate
                || p.public_key
                    .as_deref()
                    .is_some_and(|key| !proof.continues(key, p.revision))
            {
                p.conflicting_key = Some(proof.public_key);
                Some("identity_conflict")
            } else if proof.revision < p.revision
                || (p.withdrawal.is_some() && proof.revision <= p.revision)
            {
                Some("old_revision")
            } else {
                p.name = proof.name;
                p.public_key = Some(proof.public_key);
                p.revision = proof.revision;
                p.withdrawal = None;
                p.conflicting_key = None;
                p.ready = proof.ready;
                None
            }
        }
        Observation::LegacySeed
            if SEEDS.contains(&origin) && p.public_key.is_none() && p.withdrawal.is_none() =>
        {
            p.ready = true;
            None
        }
        Observation::LegacySeed => Some("unsigned_response"),
        Observation::Unavailable(reason) => Some(reason),
    };
    let jitter: i64 = rand::thread_rng().gen_range(0..=10);
    if let Some(reason) = failure {
        p.failures = p.failures.saturating_add(1);
        if reason == "not_participating" {
            p.ready = false;
        }
        p.error = Some(reason.into());
        let delay = 55_i64 << p.failures.saturating_sub(3).min(6);
        p.next_probe = time + delay + jitter;
    } else {
        p.failures = 0;
        p.last_verified = time;
        p.next_probe = time + 55 + jitter;
        p.error = (!p.ready).then(|| "service_degraded".into());
    }
}

// Limit unverified siblings under the same DNS parent. Independent origins
// that have already proven their identities no longer consume this budget.
fn dns_bucket(origin: &str) -> &str {
    let host = origin.trim_start_matches("https://");
    host.split_once('.')
        .filter(|(_, parent)| parent.contains('.'))
        .map_or(host, |(_, parent)| parent)
}

pub(super) fn add_candidate(
    disk: &mut Disk,
    origin: &str,
    source: &str,
    local: &str,
    time: i64,
) -> bool {
    if origin == local
        || disk
            .owner
            .settings
            .blocked_origins
            .iter()
            .any(|o| o == origin)
        || transport::origin(origin).ok().as_deref() != Some(origin)
    {
        return false;
    }
    if let Some(p) = disk.peers.get_mut(origin) {
        // A saved conflict from the retired static list requires an independent introduction.
        if p.is_from_static_list() {
            p.source = source.into();
            p.require_new_probe(time);
            return true;
        }
        return false;
    }
    let trusted_input = matches!(source, "seed" | "operator");
    if !trusted_input {
        let pending = disk
            .peers
            .values()
            .filter(|p| p.public_key.is_none() && p.source == source)
            .count();
        if pending >= MAX_HINTS {
            return false;
        }
        // Cap referrals under one DNS suffix independently of the source.
        let bucket = dns_bucket(origin);
        if disk
            .peers
            .iter()
            .filter(|(o, p)| p.public_key.is_none() && dns_bucket(o) == bucket)
            .count()
            >= 8
        {
            return false;
        }
    }
    let limit = if trusted_input {
        MAX_PEERS
    } else {
        MAX_PEERS - 24
    };
    if disk.peers.len() >= limit {
        let evict = disk
            .peers
            .iter()
            .filter(|(o, p)| {
                p.public_key.is_none()
                    && p.conflicting_key.is_none()
                    && !SEEDS.contains(&o.as_str())
                    && !disk.owner.settings.extra_seeds.contains(o)
                    && p.failures >= 3
                    && p.since < time - 900
            })
            .min_by_key(|(_, p)| p.since)
            .map(|(o, _)| o.clone());
        if let Some(o) = evict {
            disk.peers.remove(&o);
        } else {
            return false;
        }
    }
    let mut peer = Peer::new(source, time);
    if let Some(pin) = disk.retired.remove(origin) {
        peer.public_key = Some(pin.public_key);
        peer.revision = pin.revision;
        peer.withdrawal = pin.withdrawal;
    }
    disk.peers.insert(origin.into(), peer);
    true
}

pub(super) fn prepare(
    disk: &mut Disk,
    local: &str,
    inbound: BTreeMap<String, String>,
    time: i64,
) -> bool {
    let mut changed = disk.prune_peers(time);
    for seed in SEEDS {
        changed |= add_candidate(disk, seed, "seed", local, time);
    }
    for o in disk.owner.settings.extra_seeds.clone() {
        changed |= add_candidate(disk, &o, "operator", local, time);
    }
    for (o, source) in inbound {
        if disk.owner.settings.blocked_origins.contains(&o) {
            continue;
        }
        changed |= add_candidate(disk, &o, &source, local, time);
        if let Some(p) = disk.peers.get_mut(&o)
            && p.next_probe > time
            && time.saturating_sub(p.last_attempt) >= 55
        {
            p.next_probe = time;
            changed = true;
        }
    }
    changed
}

async fn exchange_with(origin: String, notice: Option<Notice>, pull: bool) -> (String, Exchange) {
    let mut result = Exchange::default();
    if let Ok(client) = transport::client(&origin).await {
        if let Some(notice) = notice {
            let _ = client
                .post(format!("{origin}/v1/federation/announce"))
                .json(&notice)
                .send()
                .await;
        }
        if pull
            && let Ok(resp) = client
                .get(format!("{origin}/v1/federation/peers.json"))
                .send()
                .await
            && let Ok(list) = transport::json::<Exchange>(resp).await
            && list.origins.len() <= MAX_HINTS
            && list.withdrawals.len() <= MAX_HINTS
        {
            result = list;
        }
    }
    (origin, result)
}

impl Federation {
    async fn cycle(self: &Arc<Self>, next_exchange: &mut i64, bootstrap: bool) -> Result<()> {
        let time = now();
        let (local, mode) = {
            let disk = self.disk.read().unwrap();
            (disk.owner.clone(), self.mode(&disk.owner))
        };
        let revision = local.revision;
        let leave = local.withdrawal.as_ref().filter(|e| e.fresh(time));
        if (mode == Mode::Off || !self.public_dns(time)) && leave.is_none() {
            return Ok(());
        }
        let inbound = std::mem::take(&mut self.admission.lock().unwrap().hints);
        let own_origin = self.origin.clone();
        if mode != Mode::Off && self.public_dns(time) {
            self.change(move |d| {
                if d.owner.revision != revision {
                    return Ok(false);
                }
                let mut changed = prepare(d, &own_origin, inbound, time);
                if bootstrap {
                    for (o, p) in &mut d.peers {
                        if SEEDS.contains(&o.as_str()) || d.owner.settings.extra_seeds.contains(o) {
                            changed |= p.next_probe != 0;
                            p.next_probe = 0;
                        }
                    }
                }
                Ok(changed)
            })
            .await?;
            let mut due: Vec<_> = {
                let d = self.disk.read().unwrap();
                d.peers
                    .iter()
                    .filter(|(o, p)| {
                        !local.settings.blocked_origins.contains(o) && p.probe_due(time)
                    })
                    .map(|(o, p)| (p.next_probe, o.clone(), p.public_key.is_none()))
                    .collect()
            };
            due.sort();
            due.truncate(PROBE_BATCH);
            let results: Vec<_> = stream::iter(due)
                .map(|(_, o, unpinned)| async move {
                    let result = probe(&o, unpinned).await;
                    (o, result, now())
                })
                .buffer_unordered(CONCURRENCY)
                .collect()
                .await;
            if !results.is_empty() {
                self.change(move |d| {
                    if d.owner.revision != revision {
                        return Ok(false);
                    }
                    for (o, result, at) in results {
                        apply(d, &o, result, at);
                    }
                    Ok(true)
                })
                .await?;
            }
        }
        if (time + 1..=time + 60).contains(next_exchange) {
            return Ok(());
        }
        *next_exchange = time + rand::thread_rng().gen_range(47..=60);
        let mut contacts: Vec<_> = SEEDS
            .iter()
            .map(|s| s.to_string())
            .chain(local.settings.extra_seeds.iter().cloned())
            .collect();
        let verified = {
            let disk = self.disk.read().unwrap();
            if disk.owner.revision != revision {
                return Ok(());
            }
            let mut known: Vec<_> = disk
                .peers
                .iter()
                .filter(|(o, p)| p.public_key.is_some() && p.active(o, now()))
                .map(|(o, _)| o.clone())
                .collect();
            known.shuffle(&mut rand::thread_rng());
            contacts.extend(
                known
                    .iter()
                    .take(if leave.is_some() { MAX_PEERS } else { 3 })
                    .cloned(),
            );
            known
        };
        contacts.sort();
        contacts.dedup();
        // Announce only after a successful direct handshake. A down seed follows the same
        // probe backoff as any other site and receives no periodic unsolicited POST.
        contacts.retain(|o| {
            verified.contains(o) && o != &self.origin && !local.settings.blocked_origins.contains(o)
        });
        let responses: Vec<_> = stream::iter(contacts)
            .map(|o| {
                let notice = if let Some(w) = leave {
                    Some(Notice::Leave {
                        withdrawal: w.clone(),
                    })
                } else if mode == Mode::Public {
                    Some(Notice::Join {
                        origin: self.origin.clone(),
                    })
                } else {
                    None
                };
                // Even configured bootstrap hosts must prove their identity before supplying referrals.
                let pull = leave.is_none() && mode != Mode::Off;
                async move { exchange_with(o, notice, pull).await }
            })
            .buffer_unordered(CONCURRENCY)
            .collect()
            .await;
        if mode != Mode::Off
            && responses
                .iter()
                .any(|(_, x)| !x.origins.is_empty() || !x.withdrawals.is_empty())
        {
            let own = self.origin.clone();
            self.change(move |disk| {
                if disk.owner.revision != revision {
                    return Ok(false);
                }
                let mut changed = false;
                for (source, list) in responses {
                    for exit in list.withdrawals {
                        changed |= disk.accept_exit(&exit, now());
                    }
                    for o in list.origins {
                        changed |= add_candidate(disk, &o, &source, &own, now());
                    }
                }
                Ok(changed)
            })
            .await?;
        }
        Ok(())
    }
}

pub async fn run(state: ServerState) -> Result<()> {
    let f = &state.federation;
    let mut next_exchange = 0;
    let mut last_revision = 0;
    let mut dns_check = tokio::time::Instant::now();
    loop {
        let (revision, mode) = {
            let disk = f.disk.read().unwrap();
            (disk.owner.revision, f.mode(&disk.owner))
        };
        let bootstrap = revision != last_revision;
        if bootstrap {
            last_revision = revision;
            next_exchange = 0;
            dns_check = tokio::time::Instant::now();
        }
        if mode != Mode::Off && tokio::time::Instant::now() >= dns_check {
            // A private split-DNS deployment must not advertise or contact the public network by default.
            let public = transport::public_addresses(&f.origin).await.is_ok();
            f.dns_valid_until
                .store(if public { now() + 300 } else { -1 }, Ordering::Relaxed);
            dns_check =
                tokio::time::Instant::now() + Duration::from_secs(if public { 240 } else { 60 });
        }
        tokio::select! {
            _ = f.wake.notified() => continue,
            result = f.cycle(&mut next_exchange, bootstrap) => {
                if let Err(error) = result { tracing::warn!(%error, "federation directory update failed"); }
            }
        }
        tokio::select! { _ = f.wake.notified() => {}, _ = tokio::time::sleep(Duration::from_secs(4)) => {} }
    }
}
