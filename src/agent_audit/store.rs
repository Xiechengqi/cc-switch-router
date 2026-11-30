//! SQL for capture sessions, signatures and labels (schema 0138). Every
//! function takes a borrowed connection so callers decide the transaction.
use super::{CaptureFilter, CaptureMeta, MAX_SIGNATURE_USERS, PendingSignature, RETENTION_DAYS};
use crate::agent_detect::{
    AGENT_DETECT_RULESET, AgentDetection, AgentKey, HeaderPairs, detect_agent,
};
use crate::db::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use crate::error::AppError;
use crate::market_wallet_policy::db_error;
use axum::http::StatusCode;
use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use std::collections::BTreeMap;

pub const LABELS: &[&str] = &[
    "claude-code",
    "codex",
    "grok",
    "agy",
    "opencode",
    "pi",
    "other",
    "unknown",
];

/// UTC, second precision, comparable as text (the schema 0138 convention).
pub fn ts(time: DateTime<Utc>) -> String {
    time.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn parse_ts(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|time| time.with_timezone(&Utc))
}

fn not_found(id: &str) -> AppError {
    AppError::Coded {
        status: StatusCode::NOT_FOUND,
        code: "agent_capture_not_found",
        message: "capture session not found".into(),
        details: serde_json::json!({ "captureId": id }),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSessionView {
    pub id: String,
    pub created_by: String,
    pub created_by_email: Option<String>,
    pub created_at: String,
    pub reason: String,
    pub scope: String,
    pub scope_user_id: Option<String>,
    pub scope_email: Option<String>,
    pub filter: String,
    pub sample_rate_percent: i64,
    pub max_signatures: i64,
    pub expires_at: String,
    pub ended_at: Option<String>,
    pub end_reason: Option<String>,
    pub active: bool,
    pub signature_count: i64,
    pub hit_count: i64,
    pub dropped_count: i64,
}

const SESSION_SELECT: &str = "SELECT s.id, s.created_by, cu.email_normalized, s.created_at,
        s.reason, s.scope_kind, s.scope_user_id, su.email_normalized, s.filter,
        s.sample_rate_percent, s.max_signatures, s.expires_at, s.ended_at, s.end_reason,
        s.signature_count, s.hit_count, s.dropped_count
     FROM agent_capture_sessions s
     LEFT JOIN users cu ON cu.id = s.created_by
     LEFT JOIN users su ON su.id = s.scope_user_id";

fn session_row(row: &Row<'_>, now: &str) -> crate::db::Result<CaptureSessionView> {
    let expires_at: String = row.get(11)?;
    let ended_at: Option<String> = row.get(12)?;
    Ok(CaptureSessionView {
        id: row.get(0)?,
        created_by: row.get(1)?,
        created_by_email: row.get(2)?,
        created_at: row.get(3)?,
        reason: row.get(4)?,
        scope: row.get(5)?,
        scope_user_id: row.get(6)?,
        scope_email: row.get(7)?,
        filter: row.get(8)?,
        sample_rate_percent: row.get(9)?,
        max_signatures: row.get(10)?,
        active: ended_at.is_none() && expires_at.as_str() > now,
        expires_at,
        ended_at,
        end_reason: row.get(13)?,
        signature_count: row.get(14)?,
        hit_count: row.get(15)?,
        dropped_count: row.get(16)?,
    })
}

pub fn session_view(conn: &Connection, id: &str) -> Result<Option<CaptureSessionView>, AppError> {
    let now = ts(Utc::now());
    conn.query_row(
        &format!("{SESSION_SELECT} WHERE s.id = ?1"),
        params![id],
        |row| session_row(row, &now),
    )
    .optional()
    .map_err(db_error("read agent capture session"))
}

pub fn active_session_view(conn: &Connection) -> Result<Option<CaptureSessionView>, AppError> {
    let now = ts(Utc::now());
    conn.query_row(
        &format!(
            "{SESSION_SELECT} WHERE s.ended_at IS NULL AND s.expires_at > ?1
             ORDER BY s.created_at DESC LIMIT 1"
        ),
        params![now],
        |row| session_row(row, &now),
    )
    .optional()
    .map_err(db_error("read active agent capture session"))
}

/// Sessions created in the retention window, newest first.
pub fn list_sessions(conn: &Connection) -> Result<Vec<CaptureSessionView>, AppError> {
    let now = Utc::now();
    let now_text = ts(now);
    let since = ts(now - Duration::days(RETENTION_DAYS));
    let mut statement = conn
        .prepare(&format!(
            "{SESSION_SELECT} WHERE s.created_at >= ?1 OR s.ended_at IS NULL
             ORDER BY s.created_at DESC LIMIT 200"
        ))
        .map_err(db_error("list agent capture sessions"))?;
    statement
        .query_map(params![since], |row| session_row(row, &now_text))
        .map_err(db_error("list agent capture sessions"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error("list agent capture sessions"))
}

/// Ends every session whose time ran out. Returns how many ended.
pub fn expire_sessions(conn: &Connection, now: DateTime<Utc>) -> Result<usize, AppError> {
    conn.execute(
        "UPDATE agent_capture_sessions
         SET ended_at = expires_at, end_reason = 'expired'
         WHERE ended_at IS NULL AND expires_at <= ?1",
        params![ts(now)],
    )
    .map_err(db_error("expire agent capture sessions"))
}

/// The active session for the request-path snapshot, with the signatures it
/// already holds.
pub fn load_active(conn: &Connection) -> Result<Option<(CaptureMeta, Vec<String>)>, AppError> {
    let now = ts(Utc::now());
    let row = conn
        .query_row(
            "SELECT id, scope_kind, scope_user_id, filter, sample_rate_percent,
                    max_signatures, expires_at
             FROM agent_capture_sessions
             WHERE ended_at IS NULL AND expires_at > ?1
             ORDER BY created_at DESC LIMIT 1",
            params![now],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, String>(6)?,
                ))
            },
        )
        .optional()
        .map_err(db_error("load active agent capture"))?;
    let Some((id, scope_kind, scope_user_id, filter, rate, max, expires_at)) = row else {
        return Ok(None);
    };
    let (Some(filter), Some(expires_at)) = (CaptureFilter::parse(&filter), parse_ts(&expires_at))
    else {
        return Err(AppError::Internal(format!(
            "agent capture session {id} has an invalid filter or expiry"
        )));
    };
    let scope_user_id = match scope_kind.as_str() {
        "all" => None,
        // The scoped user was deleted (ON DELETE SET NULL): capture nobody.
        _ => Some(scope_user_id.unwrap_or_default()),
    };
    let mut statement = conn
        .prepare("SELECT signature FROM agent_capture_signatures WHERE session_id = ?1")
        .map_err(db_error("load agent capture signatures"))?;
    let known = statement
        .query_map(params![id], |row| row.get::<_, String>(0))
        .map_err(db_error("load agent capture signatures"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error("load agent capture signatures"))?;
    Ok(Some((
        CaptureMeta {
            id,
            scope_user_id,
            filter,
            sample_rate_percent: rate.clamp(1, 100) as u8,
            max_signatures: max.max(0) as usize,
            expires_at,
        },
        known,
    )))
}

pub struct NewCapture {
    pub scope_user_id: Option<String>,
    pub filter: CaptureFilter,
    pub duration_minutes: i64,
    pub sample_rate_percent: i64,
    pub max_signatures: i64,
    pub reason: String,
}

/// Starts a session. At most one session is active at a time.
pub fn create_session(
    conn: &Connection,
    input: &NewCapture,
    created_by: &str,
    now: DateTime<Utc>,
) -> Result<CaptureSessionView, AppError> {
    expire_sessions(conn, now)?;
    let active = conn
        .query_row(
            "SELECT id FROM agent_capture_sessions WHERE ended_at IS NULL LIMIT 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(db_error("check active agent capture"))?;
    if let Some(capture_id) = active {
        return Err(AppError::coded_conflict(
            "agent_capture_active",
            "another capture session is still running",
            serde_json::json!({ "captureId": capture_id }),
        ));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let scope_kind = if input.scope_user_id.is_some() {
        "user"
    } else {
        "all"
    };
    conn.execute(
        "INSERT INTO agent_capture_sessions
            (id, created_by, created_at, reason, scope_kind, scope_user_id, filter,
             sample_rate_percent, max_signatures, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            id,
            created_by,
            ts(now),
            input.reason,
            scope_kind,
            input.scope_user_id,
            input.filter.as_str(),
            input.sample_rate_percent,
            input.max_signatures,
            ts(now + Duration::minutes(input.duration_minutes)),
        ],
    )
    .map_err(db_error("create agent capture session"))?;
    session_view(conn, &id)?.ok_or_else(|| not_found(&id))
}

/// Ends a running session. Stopping an ended session returns it unchanged.
pub fn stop_session(
    conn: &Connection,
    id: &str,
    now: DateTime<Utc>,
) -> Result<CaptureSessionView, AppError> {
    expire_sessions(conn, now)?;
    conn.execute(
        "UPDATE agent_capture_sessions SET ended_at = ?2, end_reason = 'stopped'
         WHERE id = ?1 AND ended_at IS NULL",
        params![id, ts(now)],
    )
    .map_err(db_error("stop agent capture session"))?;
    session_view(conn, id)?.ok_or_else(|| not_found(id))
}

fn delete_session_rows(conn: &Connection, id: &str) -> Result<(), AppError> {
    for sql in [
        "DELETE FROM agent_capture_signature_users WHERE session_id = ?1",
        "DELETE FROM agent_capture_signatures WHERE session_id = ?1",
        "DELETE FROM agent_capture_sessions WHERE id = ?1",
    ] {
        conn.execute(sql, params![id])
            .map_err(db_error("delete agent capture session"))?;
    }
    Ok(())
}

/// Deletes an ended session and its samples.
pub fn delete_session(
    conn: &Connection,
    id: &str,
    now: DateTime<Utc>,
) -> Result<CaptureSessionView, AppError> {
    expire_sessions(conn, now)?;
    let session = session_view(conn, id)?.ok_or_else(|| not_found(id))?;
    if session.ended_at.is_none() {
        return Err(AppError::coded_conflict(
            "agent_capture_still_active",
            "stop the capture session before deleting it",
            serde_json::json!({ "captureId": id }),
        ));
    }
    delete_session_rows(conn, id)?;
    Ok(session)
}

/// Deletes sessions that ended more than [`RETENTION_DAYS`] ago.
pub fn cleanup(conn: &Connection, now: DateTime<Utc>) -> Result<usize, AppError> {
    expire_sessions(conn, now)?;
    let cutoff = ts(now - Duration::days(RETENTION_DAYS));
    let mut statement = conn
        .prepare(
            "SELECT id FROM agent_capture_sessions
             WHERE ended_at IS NOT NULL AND ended_at < ?1",
        )
        .map_err(db_error("list expired agent captures"))?;
    let ids = statement
        .query_map(params![cutoff], |row| row.get::<_, String>(0))
        .map_err(db_error("list expired agent captures"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error("list expired agent captures"))?;
    for id in &ids {
        delete_session_rows(conn, id)?;
    }
    Ok(ids.len())
}

/// Writes one batch from the capture writer in a single transaction. Returns
/// true when a session ended (time or signature limit), so the caller reloads
/// the request-path snapshot.
pub fn flush(
    conn: &Connection,
    pending: &[PendingSignature],
    dropped: Option<&(String, u64)>,
    now: DateTime<Utc>,
) -> Result<bool, AppError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error("begin agent capture flush"))?;
    let mut ended = expire_sessions(&tx, now)? > 0;
    let mut by_session: BTreeMap<&str, Vec<&PendingSignature>> = BTreeMap::new();
    for item in pending {
        by_session
            .entry(item.first.session_id.as_str())
            .or_default()
            .push(item);
    }
    for (session_id, items) in by_session {
        let session = tx
            .query_row(
                "SELECT signature_count, max_signatures FROM agent_capture_sessions
                 WHERE id = ?1 AND ended_at IS NULL",
                params![session_id],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()
            .map_err(db_error("read agent capture session"))?;
        // Samples of a session that ended meanwhile are discarded.
        let Some((mut signature_count, max_signatures)) = session else {
            continue;
        };
        let mut hits = 0i64;
        let mut over_limit = 0i64;
        for item in items {
            let sample = &item.first;
            let seen_at = ts(item.last_seen_at);
            let existing = tx
                .query_row(
                    "SELECT user_count FROM agent_capture_signatures
                     WHERE session_id = ?1 AND signature = ?2",
                    params![session_id, sample.signature],
                    |row| row.get::<_, i64>(0),
                )
                .optional()
                .map_err(db_error("read agent capture signature"))?;
            let mut user_count = match existing {
                Some(user_count) => {
                    tx.execute(
                        "UPDATE agent_capture_signatures
                         SET hit_count = hit_count + ?3, last_seen_at = max(last_seen_at, ?4)
                         WHERE session_id = ?1 AND signature = ?2",
                        params![session_id, sample.signature, item.hits, seen_at],
                    )
                    .map_err(db_error("update agent capture signature"))?;
                    user_count
                }
                None if signature_count >= max_signatures => {
                    over_limit += item.hits;
                    continue;
                }
                None => {
                    let detection = &sample.detection;
                    tx.execute(
                        "INSERT INTO agent_capture_signatures
                            (session_id, signature, app_type, method, path_template,
                             path_agent_key, query_names, headers_json, truncated,
                             detected_agent, detection_source, variant, conflict,
                             signals_json, ruleset, hit_count, user_count,
                             first_seen_at, last_seen_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
                                 ?14, ?15, ?16, 0, ?17, ?18)",
                        params![
                            session_id,
                            sample.signature,
                            sample.app_type,
                            sample.method,
                            sample.path_template,
                            sample.path_agent_key,
                            sample.query_names.join("&"),
                            serde_json::to_string(&sample.headers).unwrap_or_else(|_| "[]".into()),
                            sample.truncated,
                            detection.agent.map(AgentKey::as_str),
                            detection.source.as_str(),
                            detection.variant,
                            detection.conflict,
                            serde_json::to_string(&detection.signals)
                                .unwrap_or_else(|_| "[]".into()),
                            AGENT_DETECT_RULESET,
                            item.hits,
                            ts(sample.seen_at),
                            seen_at,
                        ],
                    )
                    .map_err(db_error("insert agent capture signature"))?;
                    signature_count += 1;
                    0
                }
            };
            hits += item.hits;
            let before = user_count;
            let mut users = item.users.iter().collect::<Vec<_>>();
            users.sort();
            for user_id in users {
                if user_count >= MAX_SIGNATURE_USERS {
                    break;
                }
                // A user deleted since the request is skipped, not an error.
                let inserted = tx
                    .execute(
                        "INSERT OR IGNORE INTO agent_capture_signature_users
                            (session_id, signature, user_id)
                         SELECT ?1, ?2, id FROM users WHERE id = ?3",
                        params![session_id, sample.signature, user_id],
                    )
                    .map_err(db_error("record agent capture user"))?;
                user_count += inserted as i64;
            }
            if user_count != before {
                tx.execute(
                    "UPDATE agent_capture_signatures SET user_count = ?3
                     WHERE session_id = ?1 AND signature = ?2",
                    params![session_id, sample.signature, user_count],
                )
                .map_err(db_error("update agent capture user count"))?;
            }
        }
        let at_limit = signature_count >= max_signatures;
        tx.execute(
            "UPDATE agent_capture_sessions
             SET signature_count = ?2, hit_count = hit_count + ?3,
                 dropped_count = dropped_count + ?4,
                 ended_at = CASE WHEN ?5 THEN ?6 ELSE ended_at END,
                 end_reason = CASE WHEN ?5 THEN 'limit' ELSE end_reason END
             WHERE id = ?1 AND ended_at IS NULL",
            params![
                session_id,
                signature_count,
                hits,
                over_limit,
                at_limit,
                ts(now)
            ],
        )
        .map_err(db_error("update agent capture session"))?;
        ended |= at_limit;
    }
    if let Some((session_id, count)) = dropped {
        tx.execute(
            "UPDATE agent_capture_sessions SET dropped_count = dropped_count + ?2 WHERE id = ?1",
            params![session_id, *count as i64],
        )
        .map_err(db_error("update agent capture dropped count"))?;
    }
    tx.commit()
        .map_err(db_error("commit agent capture flush"))?;
    Ok(ended)
}

// ---------------------------------------------------------------------------
// Signatures and labels
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VerdictFilter {
    All,
    Pending,
    Match,
    Mismatch,
    Conflict,
    Unidentified,
}

impl VerdictFilter {
    pub fn parse(raw: &str) -> Option<Self> {
        Some(match raw {
            "" | "all" => VerdictFilter::All,
            "pending" => VerdictFilter::Pending,
            "match" => VerdictFilter::Match,
            "mismatch" => VerdictFilter::Mismatch,
            "conflict" => VerdictFilter::Conflict,
            "unidentified" => VerdictFilter::Unidentified,
            _ => return None,
        })
    }
    fn sql(self) -> &'static str {
        match self {
            VerdictFilter::All => "1",
            VerdictFilter::Pending => "s.label IS NULL",
            VerdictFilter::Match => MATCH_SQL,
            VerdictFilter::Mismatch => {
                "(s.label IS NOT NULL AND NOT (COALESCE(s.label = s.detected_agent, 0) OR (s.label IN ('other', 'unknown') AND s.detected_agent IS NULL)))"
            }
            VerdictFilter::Conflict => "s.conflict = 1",
            VerdictFilter::Unidentified => "s.detected_agent IS NULL",
        }
    }
}

const MATCH_SQL: &str = "(s.label IS NOT NULL AND (COALESCE(s.label = s.detected_agent, 0) OR (s.label IN ('other', 'unknown') AND s.detected_agent IS NULL)))";

/// The verdict rule of the contract; `frontend/lib/agent-detection.ts` has
/// the same function.
pub fn verdict(label: Option<&str>, detected: Option<&str>) -> &'static str {
    match (label, detected) {
        (None, _) => "pending",
        (Some(label), Some(detected)) if label == detected => "match",
        (Some("other" | "unknown"), None) => "match",
        (Some(_), Some(_)) => "misdetected",
        (Some(_), None) => "missed",
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureView {
    pub signature: String,
    pub app_type: String,
    pub method: String,
    pub path_template: String,
    pub path_agent_key: String,
    pub query_names: Vec<String>,
    pub headers: Vec<(String, String)>,
    pub truncated: bool,
    pub detected_agent: Option<String>,
    pub detection_source: String,
    pub variant: Option<String>,
    pub conflict: bool,
    pub signals: Vec<String>,
    pub ruleset: String,
    pub hit_count: i64,
    pub user_count: i64,
    pub users: Vec<String>,
    pub first_seen_at: String,
    pub last_seen_at: String,
    pub label: Option<String>,
    pub label_note: Option<String>,
    pub label_revision: i64,
    pub labeled_by: Option<String>,
    pub labeled_at: Option<String>,
    pub verdict: &'static str,
}

const SIGNATURE_SELECT: &str = "SELECT s.signature, s.app_type, s.method, s.path_template,
        s.path_agent_key, s.query_names, s.headers_json, s.truncated, s.detected_agent,
        s.detection_source, s.variant, s.conflict, s.signals_json, s.ruleset, s.hit_count,
        s.user_count, s.first_seen_at, s.last_seen_at, s.label, s.label_note,
        s.label_revision, COALESCE(lu.email_normalized, s.labeled_by), s.labeled_at
     FROM agent_capture_signatures s
     LEFT JOIN users lu ON lu.id = s.labeled_by";

fn signature_row(row: &Row<'_>) -> crate::db::Result<SignatureView> {
    let query_names: String = row.get(5)?;
    let headers_json: String = row.get(6)?;
    let signals_json: String = row.get(12)?;
    let detected_agent: Option<String> = row.get(8)?;
    let label: Option<String> = row.get(18)?;
    Ok(SignatureView {
        signature: row.get(0)?,
        app_type: row.get(1)?,
        method: row.get(2)?,
        path_template: row.get(3)?,
        path_agent_key: row.get(4)?,
        query_names: query_names
            .split('&')
            .filter(|name| !name.is_empty())
            .map(str::to_string)
            .collect(),
        headers: serde_json::from_str(&headers_json).unwrap_or_default(),
        truncated: row.get(7)?,
        verdict: verdict(label.as_deref(), detected_agent.as_deref()),
        detected_agent,
        detection_source: row.get(9)?,
        variant: row.get(10)?,
        conflict: row.get(11)?,
        signals: serde_json::from_str(&signals_json).unwrap_or_default(),
        ruleset: row.get(13)?,
        hit_count: row.get(14)?,
        user_count: row.get(15)?,
        users: Vec::new(),
        first_seen_at: row.get(16)?,
        last_seen_at: row.get(17)?,
        label,
        label_note: row.get(19)?,
        label_revision: row.get(20)?,
        labeled_by: row.get(21)?,
        labeled_at: row.get(22)?,
    })
}

fn attach_users(
    conn: &Connection,
    session_id: &str,
    view: &mut SignatureView,
) -> Result<(), AppError> {
    let mut statement = conn
        .prepare(
            "SELECT u.email_normalized FROM agent_capture_signature_users su
             JOIN users u ON u.id = su.user_id
             WHERE su.session_id = ?1 AND su.signature = ?2
             ORDER BY u.email_normalized LIMIT 5",
        )
        .map_err(db_error("read agent capture users"))?;
    view.users = statement
        .query_map(params![session_id, view.signature], |row| {
            row.get::<_, String>(0)
        })
        .map_err(db_error("read agent capture users"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error("read agent capture users"))?;
    Ok(())
}

pub fn signature_view(
    conn: &Connection,
    session_id: &str,
    signature: &str,
) -> Result<Option<SignatureView>, AppError> {
    let view = conn
        .query_row(
            &format!("{SIGNATURE_SELECT} WHERE s.session_id = ?1 AND s.signature = ?2"),
            params![session_id, signature],
            signature_row,
        )
        .optional()
        .map_err(db_error("read agent capture signature"))?;
    let Some(mut view) = view else {
        return Ok(None);
    };
    attach_users(conn, session_id, &mut view)?;
    Ok(Some(view))
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct VerdictCounts {
    pub all: i64,
    pub pending: i64,
    #[serde(rename = "match")]
    pub matched: i64,
    pub mismatch: i64,
    pub conflict: i64,
    pub unidentified: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignaturePage {
    pub signatures: Vec<SignatureView>,
    /// Per verdict, under the Agent filter only.
    pub counts: VerdictCounts,
    /// Rows under the current verdict and Agent filters.
    pub total: i64,
    pub next_offset: Option<i64>,
}

pub fn list_signatures(
    conn: &Connection,
    session_id: &str,
    verdict: VerdictFilter,
    agent: Option<AgentKey>,
    offset: i64,
    limit: i64,
) -> Result<SignaturePage, AppError> {
    let agent = agent.map(AgentKey::as_str);
    let agent_sql = "(?2 IS NULL OR s.detected_agent = ?2)";
    let counts = conn
        .query_row(
            &format!(
                "SELECT COUNT(*),
                    COALESCE(SUM(s.label IS NULL), 0),
                    COALESCE(SUM({match_sql}), 0),
                    COALESCE(SUM({mismatch}), 0),
                    COALESCE(SUM(s.conflict = 1), 0),
                    COALESCE(SUM(s.detected_agent IS NULL), 0)
                 FROM agent_capture_signatures s
                 WHERE s.session_id = ?1 AND {agent_sql}",
                match_sql = MATCH_SQL,
                mismatch = VerdictFilter::Mismatch.sql(),
            ),
            params![session_id, agent],
            |row| {
                Ok(VerdictCounts {
                    all: row.get(0)?,
                    pending: row.get(1)?,
                    matched: row.get(2)?,
                    mismatch: row.get(3)?,
                    conflict: row.get(4)?,
                    unidentified: row.get(5)?,
                })
            },
        )
        .map_err(db_error("count agent capture signatures"))?;
    let total = match verdict {
        VerdictFilter::All => counts.all,
        VerdictFilter::Pending => counts.pending,
        VerdictFilter::Match => counts.matched,
        VerdictFilter::Mismatch => counts.mismatch,
        VerdictFilter::Conflict => counts.conflict,
        VerdictFilter::Unidentified => counts.unidentified,
    };
    let mut statement = conn
        .prepare(&format!(
            "{SIGNATURE_SELECT}
             WHERE s.session_id = ?1 AND {agent_sql} AND {verdict_sql}
             ORDER BY s.hit_count DESC, s.signature
             LIMIT ?3 OFFSET ?4",
            verdict_sql = verdict.sql(),
        ))
        .map_err(db_error("list agent capture signatures"))?;
    let mut signatures = statement
        .query_map(params![session_id, agent, limit, offset], signature_row)
        .map_err(db_error("list agent capture signatures"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error("list agent capture signatures"))?;
    for view in &mut signatures {
        attach_users(conn, session_id, view)?;
    }
    let next = offset + signatures.len() as i64;
    Ok(SignaturePage {
        next_offset: (next < total && !signatures.is_empty()).then_some(next),
        signatures,
        counts,
        total,
    })
}

pub struct LabelUpdate<'a> {
    pub signature: &'a str,
    pub expected_label_revision: i64,
}

/// Sets (or clears, with `label = None`) the label of each signature. Fails
/// on the first stale revision; the caller's transaction then rolls back, so
/// a batch is all-or-nothing.
pub fn set_labels(
    conn: &Connection,
    session_id: &str,
    updates: &[LabelUpdate<'_>],
    label: Option<&str>,
    note: Option<&str>,
    labeled_by: &str,
    now: DateTime<Utc>,
) -> Result<usize, AppError> {
    let (note, labeled_by, labeled_at) = match label {
        Some(_) => (note, Some(labeled_by), Some(ts(now))),
        None => (None, None, None),
    };
    for update in updates {
        let changed = conn
            .execute(
                "UPDATE agent_capture_signatures
                 SET label = ?3, label_note = ?4, label_revision = label_revision + 1,
                     labeled_by = ?5, labeled_at = ?6
                 WHERE session_id = ?1 AND signature = ?2 AND label_revision = ?7",
                params![
                    session_id,
                    update.signature,
                    label,
                    note,
                    labeled_by,
                    labeled_at,
                    update.expected_label_revision
                ],
            )
            .map_err(db_error("label agent capture signature"))?;
        if changed == 1 {
            continue;
        }
        let current = conn
            .query_row(
                "SELECT label_revision FROM agent_capture_signatures
                 WHERE session_id = ?1 AND signature = ?2",
                params![session_id, update.signature],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(db_error("read agent capture label"))?;
        return Err(match current {
            Some(label_revision) => AppError::coded_conflict(
                "agent_capture_label_conflict",
                "the label changed; reload before saving",
                serde_json::json!({
                    "signature": update.signature,
                    "labelRevision": label_revision,
                }),
            ),
            None => AppError::Coded {
                status: StatusCode::NOT_FOUND,
                code: "agent_capture_signature_not_found",
                message: "signature not found in this capture".into(),
                details: serde_json::json!({ "signature": update.signature }),
            },
        });
    }
    Ok(updates.len())
}

struct StoredSample {
    signature: String,
    app_type: String,
    path_template: String,
    path_agent_key: String,
    headers: Vec<(String, String)>,
    /// Stored detection: agent, source, variant, conflict, signals JSON.
    detection: (Option<String>, String, Option<String>, bool, String),
}

fn stored_samples(conn: &Connection, session_id: &str) -> Result<Vec<StoredSample>, AppError> {
    let mut statement = conn
        .prepare(
            "SELECT signature, app_type, path_template, path_agent_key, headers_json,
                    detected_agent, detection_source, variant, conflict, signals_json
             FROM agent_capture_signatures WHERE session_id = ?1",
        )
        .map_err(db_error("read agent capture samples"))?;
    statement
        .query_map(params![session_id], |row| {
            let headers_json: String = row.get(4)?;
            Ok(StoredSample {
                signature: row.get(0)?,
                app_type: row.get(1)?,
                path_template: row.get(2)?,
                path_agent_key: row.get(3)?,
                headers: serde_json::from_str(&headers_json).unwrap_or_default(),
                detection: (
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                    row.get(9)?,
                ),
            })
        })
        .map_err(db_error("read agent capture samples"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error("read agent capture samples"))
}

/// Runs the current rules over a redacted sample, exactly as the proxy would
/// with fingerprints enabled. An unknown declared Agent counts as none.
pub fn evaluate_sample(
    app_type: &str,
    path_template: &str,
    path_agent_key: &str,
    headers: &[(String, String)],
) -> AgentDetection {
    detect_agent(
        (!path_agent_key.is_empty()).then_some(path_agent_key),
        (!app_type.is_empty()).then_some(app_type),
        path_template,
        &HeaderPairs(headers),
    )
    .unwrap_or_else(|_| AgentDetection::none())
}

/// Re-runs the current rule set over every stored sample of a session.
/// Returns `(evaluated, changed)`.
pub fn reevaluate(conn: &Connection, session_id: &str) -> Result<(usize, usize), AppError> {
    let samples = stored_samples(conn, session_id)?;
    let mut changed = 0;
    for sample in &samples {
        let detection = evaluate_sample(
            &sample.app_type,
            &sample.path_template,
            &sample.path_agent_key,
            &sample.headers,
        );
        let fresh = (
            detection.agent.map(|agent| agent.as_str().to_string()),
            detection.source.as_str().to_string(),
            detection.variant.clone(),
            detection.conflict,
            serde_json::to_string(&detection.signals).unwrap_or_else(|_| "[]".into()),
        );
        // A ruleset bump alone is recorded but is not a changed result.
        if fresh != sample.detection {
            changed += 1;
        }
        conn.execute(
            "UPDATE agent_capture_signatures
             SET detected_agent = ?3, detection_source = ?4, variant = ?5, conflict = ?6,
                 signals_json = ?7, ruleset = ?8
             WHERE session_id = ?1 AND signature = ?2",
            params![
                session_id,
                sample.signature,
                fresh.0,
                fresh.1,
                fresh.2,
                fresh.3,
                fresh.4,
                AGENT_DETECT_RULESET,
            ],
        )
        .map_err(db_error("reevaluate agent capture signature"))?;
    }
    Ok((samples.len(), changed))
}

/// Labelled samples as fixture cases (`tests/fixtures/agent_detect/`).
pub fn fixtures(conn: &Connection, session_id: &str) -> Result<Vec<serde_json::Value>, AppError> {
    let mut statement = conn
        .prepare(
            "SELECT signature, app_type, path_template, path_agent_key, headers_json,
                    label, label_note, ruleset
             FROM agent_capture_signatures
             WHERE session_id = ?1 AND label IS NOT NULL
             ORDER BY hit_count DESC, signature",
        )
        .map_err(db_error("export agent capture fixtures"))?;
    let rows = statement
        .query_map(params![session_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, String>(7)?,
            ))
        })
        .map_err(db_error("export agent capture fixtures"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error("export agent capture fixtures"))?;
    Ok(rows
        .into_iter()
        .map(
            |(signature, app_type, path, path_agent_key, headers_json, label, note, ruleset)| {
                let headers: Vec<(String, String)> =
                    serde_json::from_str(&headers_json).unwrap_or_default();
                let expected = AgentKey::parse(&label).map(AgentKey::as_str);
                serde_json::json!({
                    "source": format!("capture:{session_id}/{}", &signature[..12.min(signature.len())]),
                    "ruleset": ruleset,
                    "appType": (!app_type.is_empty()).then_some(app_type),
                    "path": path,
                    "pathAgentKey": (!path_agent_key.is_empty()).then_some(path_agent_key),
                    "headers": headers,
                    "expected": { "agent": expected },
                    "note": note,
                })
            },
        )
        .collect())
}
