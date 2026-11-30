//! Owner-only capture of redacted request heads used to audit and tune Agent
//! detection rules (docs/model-hub-agent-routing-plan.md §10).
//!
//! The request path does no database work: [`AgentAuditRuntime::observe`]
//! checks an in-memory snapshot of the active session, redacts the head and
//! hands the sample to a bounded channel with `try_send`. A single writer task
//! aggregates samples by signature and flushes them in one transaction every
//! second (or every 100 samples). A full channel only increments a dropped
//! counter, so capture can never slow down or fail a proxied request.
pub mod api;
pub mod redact;
pub mod store;
#[cfg(test)]
mod tests;

use crate::agent_detect::AgentDetection;
use crate::db::Connection;
use crate::error::AppError;
use axum::http::HeaderMap;
use chrono::{DateTime, Utc};
use rand::Rng;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tokio::sync::mpsc;

pub const CHANNEL_CAPACITY: usize = 1024;
pub const FLUSH_INTERVAL: Duration = Duration::from_secs(1);
pub const FLUSH_BATCH: usize = 100;
/// Distinct users remembered per signature; the view shows "200+".
pub const MAX_SIGNATURE_USERS: i64 = 200;
/// Ended sessions (and their samples) are deleted this long after ending.
pub const RETENTION_DAYS: i64 = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureFilter {
    All,
    Unidentified,
    UnidentifiedOrConflict,
}

impl CaptureFilter {
    pub const fn as_str(self) -> &'static str {
        match self {
            CaptureFilter::All => "all",
            CaptureFilter::Unidentified => "unidentified",
            CaptureFilter::UnidentifiedOrConflict => "unidentified_or_conflict",
        }
    }
    pub fn parse(raw: &str) -> Option<Self> {
        Some(match raw {
            "all" => CaptureFilter::All,
            "unidentified" => CaptureFilter::Unidentified,
            "unidentified_or_conflict" => CaptureFilter::UnidentifiedOrConflict,
            _ => return None,
        })
    }
    pub fn accepts(self, detection: &AgentDetection) -> bool {
        match self {
            CaptureFilter::All => true,
            CaptureFilter::Unidentified => detection.agent.is_none(),
            CaptureFilter::UnidentifiedOrConflict => {
                detection.agent.is_none() || detection.conflict
            }
        }
    }
}

/// The parts of the active session the request path needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CaptureMeta {
    pub id: String,
    /// `None` captures every user.
    pub scope_user_id: Option<String>,
    pub filter: CaptureFilter,
    pub sample_rate_percent: u8,
    pub max_signatures: usize,
    pub expires_at: DateTime<Utc>,
}

#[derive(Debug)]
struct ActiveCapture {
    meta: CaptureMeta,
    /// Signatures already stored or queued. A known signature always counts a
    /// hit; only a new one is sampled and checked against the limit.
    seen: Mutex<HashSet<String>>,
    dropped: AtomicU64,
    ended: AtomicBool,
}

impl ActiveCapture {
    fn is_live(&self, now: DateTime<Utc>) -> bool {
        !self.ended.load(Ordering::Relaxed) && now < self.meta.expires_at
    }
    fn covers(&self, user_id: &str) -> bool {
        self.meta
            .scope_user_id
            .as_deref()
            .is_none_or(|scope| scope == user_id)
    }
}

/// One redacted request head on its way to the writer.
#[derive(Debug, Clone)]
pub struct CaptureSample {
    pub session_id: String,
    pub signature: String,
    pub user_id: String,
    pub app_type: String,
    pub method: String,
    pub path_template: String,
    pub path_agent_key: String,
    pub query_names: Vec<String>,
    pub headers: Vec<(String, String)>,
    pub truncated: bool,
    pub detection: AgentDetection,
    pub seen_at: DateTime<Utc>,
}

/// Request-head facts the proxy already has when it detects the Agent.
pub struct ObservedRequest<'a> {
    pub user_id: &'a str,
    pub app_type: Option<&'a str>,
    pub method: &'a str,
    pub path_template: &'a str,
    pub path_agent_key: Option<&'a str>,
    pub query: Option<&'a str>,
    pub headers: &'a HeaderMap,
    pub detection: &'a AgentDetection,
}

#[derive(Debug)]
pub struct AgentAuditRuntime {
    active: RwLock<Option<Arc<ActiveCapture>>>,
    sender: mpsc::Sender<CaptureSample>,
    receiver: Mutex<Option<mpsc::Receiver<CaptureSample>>>,
}

impl AgentAuditRuntime {
    pub fn new(active: Option<(CaptureMeta, Vec<String>)>) -> Self {
        let (sender, receiver) = mpsc::channel(CHANNEL_CAPACITY);
        let runtime = Self {
            active: RwLock::new(None),
            sender,
            receiver: Mutex::new(Some(receiver)),
        };
        runtime.install(active);
        runtime
    }

    fn current(&self) -> Option<Arc<ActiveCapture>> {
        self.active
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Replaces the snapshot. Keeps the in-memory state when the same session
    /// is still active, so a refresh does not reset the dropped counter.
    pub fn install(&self, active: Option<(CaptureMeta, Vec<String>)>) {
        let mut slot = self.active.write().unwrap_or_else(|e| e.into_inner());
        match active {
            None => {
                if let Some(old) = slot.take() {
                    old.ended.store(true, Ordering::Relaxed);
                }
            }
            Some((meta, known)) => {
                if let Some(current) = slot.as_ref()
                    && current.meta == meta
                    && !current.ended.load(Ordering::Relaxed)
                {
                    return;
                }
                let carried = slot
                    .take()
                    .filter(|old| old.meta.id == meta.id)
                    .map(|old| old.dropped.swap(0, Ordering::Relaxed))
                    .unwrap_or(0);
                *slot = Some(Arc::new(ActiveCapture {
                    meta,
                    seen: Mutex::new(known.into_iter().collect()),
                    dropped: AtomicU64::new(carried),
                    ended: AtomicBool::new(false),
                }));
            }
        }
    }

    /// The end of the active capture when it covers `user_id` (plan §10.2: the
    /// user sees that their request heads are being sampled).
    pub fn user_notice(&self, user_id: &str) -> Option<DateTime<Utc>> {
        let active = self.current()?;
        (active.is_live(Utc::now()) && active.covers(user_id)).then_some(active.meta.expires_at)
    }

    /// Called once per unified-host request after detection. Never blocks.
    pub fn observe(&self, request: ObservedRequest<'_>) {
        let Some(active) = self.current() else {
            return;
        };
        let now = Utc::now();
        if !active.is_live(now)
            || !active.covers(request.user_id)
            || !active.meta.filter.accepts(request.detection)
        {
            return;
        }
        let redacted = redact::redact_headers(request.headers);
        let query_names = redact::query_names(request.query);
        let app_type = request.app_type.unwrap_or("");
        let path_agent_key = request.path_agent_key.unwrap_or("");
        let signature = redact::signature(
            app_type,
            request.method,
            request.path_template,
            path_agent_key,
            &query_names,
            &redacted.headers,
        );
        {
            let mut seen = active.seen.lock().unwrap_or_else(|e| e.into_inner());
            if !seen.contains(&signature) {
                let rate = active.meta.sample_rate_percent;
                if rate < 100 && rand::thread_rng().gen_range(0..100u8) >= rate {
                    return;
                }
                if seen.len() >= active.meta.max_signatures {
                    // The writer ends the session at the limit.
                    active.dropped.fetch_add(1, Ordering::Relaxed);
                    return;
                }
                seen.insert(signature.clone());
            }
        }
        let sample = CaptureSample {
            session_id: active.meta.id.clone(),
            signature,
            user_id: request.user_id.to_string(),
            app_type: app_type.to_string(),
            method: crate::agent_detect::truncate(request.method, 16),
            path_template: crate::agent_detect::truncate(request.path_template, 256),
            path_agent_key: path_agent_key.to_string(),
            query_names,
            headers: redacted.headers,
            truncated: redacted.truncated,
            detection: request.detection.clone(),
            seen_at: now,
        };
        if self.sender.try_send(sample).is_err() {
            active.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// Takes the dropped count of the active session for the writer.
    fn take_dropped(&self) -> Option<(String, u64)> {
        let active = self.current()?;
        let dropped = active.dropped.swap(0, Ordering::Relaxed);
        (dropped > 0).then(|| (active.meta.id.clone(), dropped))
    }

    fn needs_expiry(&self, now: DateTime<Utc>) -> bool {
        self.current().is_some_and(|active| {
            !active.ended.load(Ordering::Relaxed) && now >= active.meta.expires_at
        })
    }

    fn take_receiver(&self) -> Option<mpsc::Receiver<CaptureSample>> {
        self.receiver
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
    }
}

/// Aggregated samples of one signature within a flush.
#[derive(Debug)]
pub(crate) struct PendingSignature {
    pub first: CaptureSample,
    pub hits: i64,
    pub users: HashSet<String>,
    pub last_seen_at: DateTime<Utc>,
}

pub(crate) fn aggregate(samples: Vec<CaptureSample>) -> Vec<PendingSignature> {
    let mut order = Vec::new();
    let mut by_key: HashMap<(String, String), PendingSignature> = HashMap::new();
    for sample in samples {
        let key = (sample.session_id.clone(), sample.signature.clone());
        match by_key.get_mut(&key) {
            Some(pending) => {
                pending.hits += 1;
                pending.users.insert(sample.user_id.clone());
                pending.last_seen_at = pending.last_seen_at.max(sample.seen_at);
            }
            None => {
                order.push(key.clone());
                by_key.insert(
                    key,
                    PendingSignature {
                        hits: 1,
                        users: HashSet::from([sample.user_id.clone()]),
                        last_seen_at: sample.seen_at,
                        first: sample,
                    },
                );
            }
        }
    }
    order
        .into_iter()
        .filter_map(|key| by_key.remove(&key))
        .collect()
}

/// Reloads the active session from the database (another instance may have
/// started, stopped or filled it) after ending any expired session.
pub async fn refresh(
    conn: &tokio::sync::Mutex<Connection>,
    runtime: &AgentAuditRuntime,
) -> Result<(), AppError> {
    let active = {
        let conn = conn.lock().await;
        store::expire_sessions(&conn, Utc::now())?;
        store::load_active(&conn)?
    };
    runtime.install(active);
    Ok(())
}

/// The single writer. Runs until the process shuts down.
pub async fn run_writer(
    conn: Arc<tokio::sync::Mutex<Connection>>,
    runtime: Arc<AgentAuditRuntime>,
) -> anyhow::Result<()> {
    let Some(mut receiver) = runtime.take_receiver() else {
        anyhow::bail!("agent capture writer already running");
    };
    let mut interval = tokio::time::interval(FLUSH_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut batch = Vec::with_capacity(FLUSH_BATCH);
    loop {
        tokio::select! {
            sample = receiver.recv() => match sample {
                Some(sample) => {
                    batch.push(sample);
                    if batch.len() < FLUSH_BATCH {
                        continue;
                    }
                }
                None => return Ok(()),
            },
            _ = interval.tick() => {}
        }
        let now = Utc::now();
        let dropped = runtime.take_dropped();
        let expire = runtime.needs_expiry(now);
        if batch.is_empty() && dropped.is_none() && !expire {
            continue;
        }
        let pending = aggregate(std::mem::take(&mut batch));
        let result = {
            let conn = conn.lock().await;
            store::flush(&conn, &pending, dropped.as_ref(), now)
        };
        match result {
            Ok(ended) => {
                if ended {
                    if let Err(error) = refresh(&conn, &runtime).await {
                        tracing::warn!(error = %error, "agent capture refresh failed");
                    }
                }
            }
            Err(error) => {
                tracing::warn!(error = %error, samples = pending.len(), "agent capture flush failed");
            }
        }
    }
}
