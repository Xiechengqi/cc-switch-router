//! Owner-wide detection mode and process-local detection counters (plan §4.6).
//!
//! The mode lives in the single-row table `model_hub_agent_policy`. Requests
//! never read the database: the snapshot is loaded at startup, replaced right
//! after a local write and re-read every 10 seconds by `version`, so several
//! instances sharing one database converge within that interval.
use super::{AGENT_DETECT_RULESET, AgentDetection, AgentKey, DetectionSource};
use crate::market_wallet_policy::db_error;
use crate::{
    ServerState,
    db::{Connection, TransactionBehavior, params},
    error::AppError,
};
use axum::{
    Json, Router,
    extract::{ConnectInfo, State},
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
    routing::get,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::sync::{Mutex, RwLock};

pub const REFRESH_INTERVAL_SECS: u64 = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DetectionMode {
    /// Fingerprint rules do not run. Explicit declarations still route.
    Off,
    /// Fingerprints run and are recorded, but never pick a layer.
    Observe,
    /// Fingerprint results pick the Agent layer too.
    Route,
}

impl DetectionMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            DetectionMode::Off => "off",
            DetectionMode::Observe => "observe",
            DetectionMode::Route => "route",
        }
    }
    pub fn parse(raw: &str) -> Option<Self> {
        Some(match raw {
            "off" => DetectionMode::Off,
            "observe" => DetectionMode::Observe,
            "route" => DetectionMode::Route,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicySnapshot {
    pub mode: DetectionMode,
    pub version: i64,
    pub updated_by: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Default)]
struct Counters {
    total: u64,
    unidentified: u64,
    conflicts: u64,
    /// Per Agent: path, header, fingerprint.
    by_agent: [[u64; 3]; 6],
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCount {
    pub agent_key: AgentKey,
    pub path: u64,
    pub header: u64,
    pub fingerprint: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CountersView {
    pub since: DateTime<Utc>,
    pub total: u64,
    pub unidentified: u64,
    pub conflicts: u64,
    pub by_agent: Vec<AgentCount>,
}

#[derive(Debug)]
pub struct AgentDetectRuntime {
    policy: RwLock<PolicySnapshot>,
    counters: Mutex<Counters>,
    started_at: DateTime<Utc>,
}

impl AgentDetectRuntime {
    pub fn new(policy: PolicySnapshot) -> Self {
        Self {
            policy: RwLock::new(policy),
            counters: Mutex::new(Counters::default()),
            started_at: Utc::now(),
        }
    }

    pub fn policy(&self) -> PolicySnapshot {
        self.policy
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn mode(&self) -> DetectionMode {
        self.policy.read().unwrap_or_else(|e| e.into_inner()).mode
    }

    /// Installs a snapshot unless an equal or newer version is already active.
    pub fn install(&self, snapshot: PolicySnapshot) {
        let mut current = self.policy.write().unwrap_or_else(|e| e.into_inner());
        if snapshot.version > current.version {
            *current = snapshot;
        }
    }

    /// The Agent that picks the routing layer: an explicit declaration in any
    /// mode, a fingerprint only in `route` mode.
    pub fn routing_agent(&self, detection: &AgentDetection) -> Option<AgentKey> {
        routing_agent(self.mode(), detection)
    }

    pub fn record(&self, detection: &AgentDetection) {
        let mut counters = self.counters.lock().unwrap_or_else(|e| e.into_inner());
        counters.total += 1;
        if detection.conflict {
            counters.conflicts += 1;
        }
        let column = match detection.source {
            DetectionSource::Path => 0,
            DetectionSource::Header => 1,
            DetectionSource::Fingerprint => 2,
            DetectionSource::None => {
                counters.unidentified += 1;
                return;
            }
        };
        if let Some(agent) = detection.agent {
            counters.by_agent[agent.index()][column] += 1;
        }
    }

    pub fn counters(&self) -> CountersView {
        let counters = self.counters.lock().unwrap_or_else(|e| e.into_inner());
        CountersView {
            since: self.started_at,
            total: counters.total,
            unidentified: counters.unidentified,
            conflicts: counters.conflicts,
            by_agent: AgentKey::ALL
                .into_iter()
                .map(|agent| {
                    let [path, header, fingerprint] = counters.by_agent[agent.index()];
                    AgentCount {
                        agent_key: agent,
                        path,
                        header,
                        fingerprint,
                    }
                })
                .collect(),
        }
    }
}

pub fn routing_agent(mode: DetectionMode, detection: &AgentDetection) -> Option<AgentKey> {
    match detection.source {
        DetectionSource::Path | DetectionSource::Header => detection.agent,
        DetectionSource::Fingerprint if mode == DetectionMode::Route => detection.agent,
        DetectionSource::Fingerprint | DetectionSource::None => None,
    }
}

pub(crate) fn policy_tx(conn: &Connection) -> Result<PolicySnapshot, AppError> {
    let (mode, version, updated_by, updated_at) = conn
        .query_row(
            "SELECT detection_mode, version, updated_by, updated_at
             FROM model_hub_agent_policy WHERE id = 1",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .map_err(db_error("read agent detection policy"))?;
    Ok(PolicySnapshot {
        mode: DetectionMode::parse(&mode)
            .ok_or_else(|| AppError::Internal(format!("unknown agent detection mode {mode:?}")))?,
        version,
        updated_by,
        updated_at,
    })
}

pub fn router() -> Router<ServerState> {
    Router::new().route(
        "/v1/admin/agent-detection",
        get(get_detection).put(set_mode),
    )
}

const NO_STORE: [(header::HeaderName, &str); 1] = [(header::CACHE_CONTROL, "private, no-store")];

async fn detection_body(state: &ServerState) -> Result<serde_json::Value, AppError> {
    let policy = state.store.agent_detect.policy();
    // Read from the database so the counters include the latest flush.
    let capture = {
        let conn = state.store.conn.lock().await;
        crate::agent_audit::store::active_session_view(&conn)?
    };
    Ok(serde_json::json!({
        "mode": policy.mode,
        "version": policy.version,
        "updatedBy": policy.updated_by,
        "updatedAt": policy.updated_at,
        "ruleset": AGENT_DETECT_RULESET,
        "counters": state.store.agent_detect.counters(),
        "activeCapture": capture,
    }))
}

async fn get_detection(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    crate::api::require_admin_session(&state, &headers).await?;
    // Pick up a write made by another instance without waiting for the tick.
    state.store.refresh_agent_detect_policy().await?;
    Ok((NO_STORE, Json(detection_body(&state).await?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SetMode {
    mode: String,
    expected_version: i64,
}

async fn set_mode(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(input): Json<SetMode>,
) -> Result<impl IntoResponse, AppError> {
    let actor = crate::api::require_admin_session(&state, &headers).await?;
    let mode = DetectionMode::parse(&input.mode).ok_or_else(|| {
        AppError::coded_bad_request(
            "agent_detection_mode_invalid",
            "mode must be off, observe or route",
            serde_json::json!({ "mode": input.mode }),
        )
    })?;
    let ip = crate::client_meta::extract_client_metadata(&headers, peer).ip;
    let after = {
        let conn = state.store.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin agent detection policy"))?;
        let before = policy_tx(&tx)?;
        let now = Utc::now().to_rfc3339();
        let updated = tx
            .execute(
                "UPDATE model_hub_agent_policy
                 SET version = version + 1, detection_mode = ?2, updated_by = ?3, updated_at = ?4
                 WHERE id = 1 AND version = ?1",
                params![input.expected_version, mode.as_str(), actor.user_id, now],
            )
            .map_err(db_error("update agent detection policy"))?;
        if updated != 1 {
            return Err(AppError::Coded {
                status: StatusCode::CONFLICT,
                code: "agent_detection_version_conflict",
                message: "agent detection mode changed; reload before saving".into(),
                details: serde_json::json!({
                    "expectedVersion": input.expected_version,
                    "currentVersion": before.version,
                }),
            });
        }
        let after = policy_tx(&tx)?;
        crate::store::record_admin_audit_tx(
            &tx,
            Some(&actor.email),
            "agent_detection.mode",
            Some(&serde_json::json!({
                "before": { "mode": before.mode, "version": before.version },
                "after": { "mode": after.mode, "version": after.version },
            })),
            ip.as_deref(),
        )?;
        tx.commit()
            .map_err(db_error("commit agent detection policy"))?;
        after
    };
    state.store.agent_detect.install(after);
    Ok((NO_STORE, Json(detection_body(&state).await?)))
}
