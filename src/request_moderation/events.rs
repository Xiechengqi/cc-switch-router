//! Event queries for the three audiences: the admin review list (everything,
//! evidence on request), the Share manager panel (enforced blocks on that
//! Share, masked account, no content) and the account's own list (its
//! enforced blocks, with a one-time appeal).

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::manage::{conflict, invalid};
use super::store::DAY_MS;
use crate::db::{
    Connection, OptionalExtension, Row, TransactionBehavior, params, params_from_iter,
};
use crate::error::AppError;
use crate::market_wallet_policy::db_error;

pub const MAX_PAGE: usize = 100;
pub const DEFAULT_PAGE: usize = 50;
pub const MAX_REASON_CHARS: usize = 500;
/// Appeals are accepted while the event still counts toward the label.
pub const APPEAL_WINDOW_MS: i64 = 30 * DAY_MS;
/// Events re-matched by one replay.
pub const MAX_REPLAY_EVENTS: usize = 500;

/// Keyset cursor `<created_ms>:<id>` over `(created_ms DESC, id DESC)`.
pub fn parse_cursor(cursor: Option<&str>) -> Result<Option<(i64, i64)>, AppError> {
    let Some(cursor) = cursor.filter(|c| !c.is_empty()) else {
        return Ok(None);
    };
    cursor
        .split_once(':')
        .and_then(|(ms, id)| Some((ms.parse().ok()?, id.parse().ok()?)))
        .map(Some)
        .ok_or_else(|| {
            invalid(
                "request_moderation_cursor_invalid",
                "invalid cursor",
                Value::Null,
            )
        })
}

fn page_size(limit: Option<usize>) -> usize {
    limit.unwrap_or(DEFAULT_PAGE).clamp(1, MAX_PAGE)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventHitView {
    pub rule_id: i64,
    pub rule_name: Option<String>,
    pub rule_revision: i64,
    pub tier: String,
    pub rule_status: String,
}

/// An event as the admin sees it (no content; evidence is read separately).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminEvent {
    pub id: i64,
    pub request_id: String,
    pub created_ms: i64,
    pub mode: String,
    pub action: String,
    pub source: String,
    pub category: String,
    pub ingress: String,
    pub method: String,
    pub path: String,
    pub model: Option<String>,
    pub user_id: Option<String>,
    pub user_email: Option<String>,
    pub gateway_id: Option<String>,
    pub share_id: Option<String>,
    pub share_name: Option<String>,
    pub ruleset_version: i64,
    pub coverage: Value,
    pub guard: Option<Value>,
    pub counted: bool,
    pub revoked_ms: Option<i64>,
    pub revoked_by: Option<String>,
    pub revoke_reason: Option<String>,
    pub appeal_ms: Option<i64>,
    pub appeal_note: Option<String>,
    pub appeal_resolved_ms: Option<i64>,
    pub appeal_resolution: Option<String>,
    pub appeal_resolved_by: Option<String>,
    pub version: i64,
    pub has_evidence: bool,
    pub hits: Vec<EventHitView>,
}

const ADMIN_COLUMNS: &str = "e.id, e.request_id, e.created_ms, e.mode, e.action, e.source,
    e.category, e.ingress, e.method, e.path, e.model, e.user_id, u.email_normalized,
    e.gateway_id, e.share_id, e.share_name, e.ruleset_version, e.coverage_json, e.guard_json,
    e.counted, e.revoked_ms, e.revoked_by, e.revoke_reason, e.appeal_ms, e.appeal_note,
    e.appeal_resolved_ms, e.appeal_resolution, e.appeal_resolved_by, e.version,
    EXISTS(SELECT 1 FROM request_moderation_evidence v WHERE v.event_id = e.id)";

fn admin_event(row: &Row<'_>) -> crate::db::Result<AdminEvent> {
    let coverage: String = row.get(17)?;
    let guard: Option<String> = row.get(18)?;
    Ok(AdminEvent {
        id: row.get(0)?,
        request_id: row.get(1)?,
        created_ms: row.get(2)?,
        mode: row.get(3)?,
        action: row.get(4)?,
        source: row.get(5)?,
        category: row.get(6)?,
        ingress: row.get(7)?,
        method: row.get(8)?,
        path: row.get(9)?,
        model: row.get(10)?,
        user_id: row.get(11)?,
        user_email: row.get(12)?,
        gateway_id: row.get(13)?,
        share_id: row.get(14)?,
        share_name: row.get(15)?,
        ruleset_version: row.get(16)?,
        coverage: serde_json::from_str(&coverage).unwrap_or(Value::Null),
        guard: guard.and_then(|g| serde_json::from_str(&g).ok()),
        counted: row.get(19)?,
        revoked_ms: row.get(20)?,
        revoked_by: row.get(21)?,
        revoke_reason: row.get(22)?,
        appeal_ms: row.get(23)?,
        appeal_note: row.get(24)?,
        appeal_resolved_ms: row.get(25)?,
        appeal_resolution: row.get(26)?,
        appeal_resolved_by: row.get(27)?,
        version: row.get(28)?,
        has_evidence: row.get(29)?,
        hits: Vec::new(),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StatusFilter {
    Counted,
    Revoked,
    AppealPending,
    Observed,
    Blocked,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminFilter {
    pub category: Option<String>,
    pub share_id: Option<String>,
    /// Account id or email.
    pub user: Option<String>,
    pub rule_id: Option<i64>,
    pub source: Option<String>,
    pub status: Option<StatusFilter>,
    pub from_ms: Option<i64>,
    pub to_ms: Option<i64>,
    pub cursor: Option<String>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminPage {
    pub items: Vec<AdminEvent>,
    pub next_cursor: Option<String>,
    pub pending_appeals: i64,
}

/// Builds `WHERE` clauses and values for the admin filter (alias `e`).
fn admin_where(
    filter: &AdminFilter,
) -> Result<(Vec<String>, Vec<crate::db::types::Value>), AppError> {
    use crate::db::types::Value as V;
    let mut clauses = Vec::new();
    let mut values: Vec<V> = Vec::new();
    let mut push = |clause: &str, value: V, clauses: &mut Vec<String>| {
        values.push(value);
        clauses.push(clause.replace('?', &format!("?{}", values.len())));
    };
    if let Some(category) = filter.category.as_deref().filter(|c| !c.is_empty()) {
        push("e.category = ?", V::Text(category.into()), &mut clauses);
    }
    if let Some(share_id) = filter.share_id.as_deref().filter(|c| !c.is_empty()) {
        push("e.share_id = ?", V::Text(share_id.into()), &mut clauses);
    }
    if let Some(user) = filter
        .user
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty())
    {
        if user.contains('@') {
            push(
                "e.user_id = (SELECT id FROM users WHERE email_normalized = ?)",
                V::Text(user.to_ascii_lowercase()),
                &mut clauses,
            );
        } else {
            push("e.user_id = ?", V::Text(user.into()), &mut clauses);
        }
    }
    if let Some(rule_id) = filter.rule_id {
        push(
            "e.id IN (SELECT event_id FROM request_moderation_event_hits WHERE rule_id = ?)",
            V::Integer(rule_id),
            &mut clauses,
        );
    }
    if let Some(source) = filter.source.as_deref().filter(|c| !c.is_empty()) {
        if !matches!(source, "rule" | "model" | "trial") {
            return Err(invalid(
                "request_moderation_filter_invalid",
                "unknown source",
                Value::Null,
            ));
        }
        push("e.source = ?", V::Text(source.into()), &mut clauses);
    }
    match filter.status {
        Some(StatusFilter::Counted) => {
            clauses.push("e.counted = 1 AND e.revoked_ms IS NULL".into())
        }
        Some(StatusFilter::Revoked) => clauses.push("e.revoked_ms IS NOT NULL".into()),
        Some(StatusFilter::AppealPending) => {
            clauses.push("e.appeal_ms IS NOT NULL AND e.appeal_resolved_ms IS NULL".into())
        }
        Some(StatusFilter::Observed) => clauses.push("e.action = 'observed'".into()),
        Some(StatusFilter::Blocked) => clauses.push("e.action = 'blocked'".into()),
        None => {}
    }
    if let Some(from) = filter.from_ms {
        push("e.created_ms >= ?", V::Integer(from), &mut clauses);
    }
    if let Some(to) = filter.to_ms {
        push("e.created_ms < ?", V::Integer(to), &mut clauses);
    }
    if let Some((ms, id)) = parse_cursor(filter.cursor.as_deref())? {
        values.push(V::Integer(ms));
        let a = values.len();
        values.push(V::Integer(id));
        let b = values.len();
        clauses.push(format!(
            "(e.created_ms < ?{a} OR (e.created_ms = ?{a} AND e.id < ?{b}))"
        ));
    }
    Ok((clauses, values))
}

fn load_hits(conn: &Connection, events: &mut [AdminEvent]) -> Result<(), AppError> {
    let context = "load request moderation event hits";
    if events.is_empty() {
        return Ok(());
    }
    let placeholders = (1..=events.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT h.event_id, h.rule_id, r.name, h.rule_revision, h.tier, h.rule_status
         FROM request_moderation_event_hits h
         LEFT JOIN request_moderation_rules r ON r.id = h.rule_id
         WHERE h.event_id IN ({placeholders}) ORDER BY h.rule_id"
    );
    let mut statement = conn.prepare(&sql).map_err(db_error(context))?;
    let rows = statement
        .query_map(params_from_iter(events.iter().map(|e| e.id)), |row| {
            Ok((
                row.get::<_, i64>(0)?,
                EventHitView {
                    rule_id: row.get(1)?,
                    rule_name: row.get(2)?,
                    rule_revision: row.get(3)?,
                    tier: row.get(4)?,
                    rule_status: row.get(5)?,
                },
            ))
        })
        .map_err(db_error(context))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error(context))?;
    for (event_id, hit) in rows {
        if let Some(event) = events.iter_mut().find(|e| e.id == event_id) {
            event.hits.push(hit);
        }
    }
    Ok(())
}

pub fn pending_appeals(conn: &Connection) -> Result<i64, AppError> {
    conn.query_row(
        "SELECT COUNT(*) FROM request_moderation_events
         WHERE appeal_ms IS NOT NULL AND appeal_resolved_ms IS NULL",
        [],
        |row| row.get::<_, i64>(0),
    )
    .map_err(db_error("count request moderation appeals"))
}

pub fn admin_list(conn: &Connection, filter: &AdminFilter) -> Result<AdminPage, AppError> {
    let context = "list request moderation events";
    let limit = page_size(filter.limit);
    let (clauses, values) = admin_where(filter)?;
    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };
    let sql = format!(
        "SELECT {ADMIN_COLUMNS} FROM request_moderation_events e
         LEFT JOIN users u ON u.id = e.user_id
         {where_sql}
         ORDER BY e.created_ms DESC, e.id DESC LIMIT {}",
        limit + 1
    );
    let mut items = {
        let mut statement = conn.prepare(&sql).map_err(db_error(context))?;
        statement
            .query_map(params_from_iter(values), admin_event)
            .map_err(db_error(context))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error(context))?
    };
    let next_cursor = (items.len() > limit).then(|| {
        items.truncate(limit);
        let last = items.last().expect("page has items");
        format!("{}:{}", last.created_ms, last.id)
    });
    load_hits(conn, &mut items)?;
    Ok(AdminPage {
        items,
        next_cursor,
        pending_appeals: pending_appeals(conn)?,
    })
}

pub fn admin_event_by_id(conn: &Connection, id: i64) -> Result<AdminEvent, AppError> {
    let sql = format!(
        "SELECT {ADMIN_COLUMNS} FROM request_moderation_events e
         LEFT JOIN users u ON u.id = e.user_id WHERE e.id = ?1"
    );
    let mut event = conn
        .query_row(&sql, params![id], admin_event)
        .optional()
        .map_err(db_error("load request moderation event"))?
        .ok_or_else(|| AppError::NotFound("event not found".into()))?;
    load_hits(conn, std::slice::from_mut(&mut event))?;
    Ok(event)
}

/// The sealed evidence of an event and the request id it is bound to.
pub fn sealed_evidence(
    conn: &Connection,
    id: i64,
) -> Result<Option<(String, (String, String, i64))>, AppError> {
    conn.query_row(
        "SELECT e.request_id, v.ciphertext, v.nonce, v.key_version
         FROM request_moderation_events e
         JOIN request_moderation_evidence v ON v.event_id = e.id
         WHERE e.id = ?1",
        params![id],
        |row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?))),
    )
    .optional()
    .map_err(db_error("load request moderation evidence"))
}

fn check_reason(reason: &str, required: bool) -> Result<String, AppError> {
    let reason = reason.trim();
    if (required && reason.is_empty()) || reason.chars().count() > MAX_REASON_CHARS {
        return Err(invalid(
            "request_moderation_reason_invalid",
            "reason must be 1-500 characters",
            Value::Null,
        ));
    }
    Ok(reason.to_string())
}

fn begin<'c>(
    conn: &'c Connection,
    context: &'static str,
) -> Result<crate::db::Transaction<'c>, AppError> {
    conn.transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error(context))
}

/// Revokes an event. A pending appeal on it is resolved as revoked.
pub fn revoke(
    conn: &Connection,
    id: i64,
    expected_version: i64,
    reason: &str,
    actor: &str,
    now_ms: i64,
) -> Result<(AdminEvent, AdminEvent), AppError> {
    let context = "revoke request moderation event";
    let reason = check_reason(reason, true)?;
    let tx = begin(conn, context)?;
    let before = admin_event_by_id(&tx, id)?;
    if before.version != expected_version {
        return Err(conflict("event", before.version));
    }
    if before.revoked_ms.is_some() {
        return Err(invalid(
            "request_moderation_already_revoked",
            "already revoked",
            Value::Null,
        ));
    }
    if before.action != "blocked" {
        return Err(invalid(
            "request_moderation_not_blocked",
            "only blocked events can be revoked",
            Value::Null,
        ));
    }
    tx.execute(
        "UPDATE request_moderation_events
         SET revoked_ms = ?1, revoked_by = ?2, revoke_reason = ?3, version = version + 1,
             appeal_resolved_ms = CASE WHEN appeal_ms IS NOT NULL AND appeal_resolved_ms IS NULL
                                       THEN ?1 ELSE appeal_resolved_ms END,
             appeal_resolution = CASE WHEN appeal_ms IS NOT NULL AND appeal_resolved_ms IS NULL
                                      THEN 'revoked' ELSE appeal_resolution END,
             appeal_resolved_by = CASE WHEN appeal_ms IS NOT NULL AND appeal_resolved_ms IS NULL
                                       THEN ?2 ELSE appeal_resolved_by END
         WHERE id = ?4",
        params![now_ms, actor, reason, id],
    )
    .map_err(db_error(context))?;
    let after = admin_event_by_id(&tx, id)?;
    tx.commit().map_err(db_error(context))?;
    Ok((before, after))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Resolution {
    Upheld,
    Revoked,
}

pub fn resolve_appeal(
    conn: &Connection,
    id: i64,
    expected_version: i64,
    resolution: Resolution,
    reason: &str,
    actor: &str,
    now_ms: i64,
) -> Result<(AdminEvent, AdminEvent), AppError> {
    let context = "resolve request moderation appeal";
    let reason = check_reason(reason, resolution == Resolution::Revoked)?;
    let tx = begin(conn, context)?;
    let before = admin_event_by_id(&tx, id)?;
    if before.version != expected_version {
        return Err(conflict("event", before.version));
    }
    if before.appeal_ms.is_none() || before.appeal_resolved_ms.is_some() {
        return Err(invalid(
            "request_moderation_no_appeal",
            "no pending appeal",
            Value::Null,
        ));
    }
    match resolution {
        Resolution::Upheld => tx.execute(
            "UPDATE request_moderation_events
             SET appeal_resolved_ms = ?1, appeal_resolution = 'upheld', appeal_resolved_by = ?2,
                 version = version + 1
             WHERE id = ?3",
            params![now_ms, actor, id],
        ),
        Resolution::Revoked => tx.execute(
            "UPDATE request_moderation_events
             SET appeal_resolved_ms = ?1, appeal_resolution = 'revoked', appeal_resolved_by = ?2,
                 revoked_ms = COALESCE(revoked_ms, ?1), revoked_by = COALESCE(revoked_by, ?2),
                 revoke_reason = COALESCE(revoke_reason, ?3), version = version + 1
             WHERE id = ?4",
            params![now_ms, actor, reason, id],
        ),
    }
    .map_err(db_error(context))?;
    let after = admin_event_by_id(&tx, id)?;
    tx.commit().map_err(db_error(context))?;
    Ok((before, after))
}

/// Events a bulk revoke by rule would touch: unrevoked blocks that hit the
/// rule in `[from_ms, to_ms)`.
const BY_RULE: &str = "FROM request_moderation_events
     WHERE action = 'blocked' AND revoked_ms IS NULL AND created_ms >= ?2 AND created_ms < ?3
       AND id IN (SELECT event_id FROM request_moderation_event_hits WHERE rule_id = ?1)";

pub fn count_by_rule(
    conn: &Connection,
    rule_id: i64,
    from_ms: i64,
    to_ms: i64,
) -> Result<(i64, i64), AppError> {
    conn.query_row(
        &format!("SELECT COUNT(*), COALESCE(SUM(counted), 0) {BY_RULE}"),
        params![rule_id, from_ms, to_ms],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
    )
    .map_err(db_error("count request moderation events by rule"))
}

/// Revokes every matching block in one transaction; returns how many.
pub fn revoke_by_rule(
    conn: &Connection,
    rule_id: i64,
    from_ms: i64,
    to_ms: i64,
    reason: &str,
    actor: &str,
    now_ms: i64,
) -> Result<usize, AppError> {
    let context = "revoke request moderation events by rule";
    let reason = check_reason(reason, true)?;
    if from_ms >= to_ms {
        return Err(invalid(
            "request_moderation_filter_invalid",
            "empty time range",
            Value::Null,
        ));
    }
    let tx = begin(conn, context)?;
    let changed = tx
        .execute(
            &format!(
                "UPDATE request_moderation_events
                 SET revoked_ms = ?4, revoked_by = ?5, revoke_reason = ?6, version = version + 1,
                     appeal_resolved_ms = CASE WHEN appeal_ms IS NOT NULL AND appeal_resolved_ms IS NULL
                                               THEN ?4 ELSE appeal_resolved_ms END,
                     appeal_resolution = CASE WHEN appeal_ms IS NOT NULL AND appeal_resolved_ms IS NULL
                                              THEN 'revoked' ELSE appeal_resolution END,
                     appeal_resolved_by = CASE WHEN appeal_ms IS NOT NULL AND appeal_resolved_ms IS NULL
                                               THEN ?5 ELSE appeal_resolved_by END
                 WHERE id IN (SELECT id {BY_RULE})"
            ),
            params![rule_id, from_ms, to_ms, now_ms, actor, reason],
        )
        .map_err(db_error(context))?;
    tx.commit().map_err(db_error(context))?;
    Ok(changed)
}

// --------------------------------------------------------------- Share view

/// A block on a Share as its manager sees it: no content, masked account.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareEvent {
    pub id: i64,
    pub request_id: String,
    pub created_ms: i64,
    pub category: String,
    pub account: Option<String>,
    pub model: Option<String>,
    pub counted: bool,
    pub revoked: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub items: Vec<T>,
    pub next_cursor: Option<String>,
}

fn keyset(cursor: Option<(i64, i64)>, first: usize) -> String {
    match cursor {
        Some(_) => format!(
            "AND (e.created_ms < ?{first} OR (e.created_ms = ?{first} AND e.id < ?{}))",
            first + 1
        ),
        None => String::new(),
    }
}

fn finish<T>(mut items: Vec<T>, limit: usize, key: impl Fn(&T) -> (i64, i64)) -> Page<T> {
    let next_cursor = (items.len() > limit).then(|| {
        items.truncate(limit);
        let (ms, id) = key(items.last().expect("page has items"));
        format!("{ms}:{id}")
    });
    Page { items, next_cursor }
}

/// Only enforced blocks: observed and trial events exist to tune rules and
/// stay with the admin.
pub fn share_list(
    conn: &Connection,
    share_id: &str,
    cursor: Option<&str>,
    limit: Option<usize>,
) -> Result<Page<ShareEvent>, AppError> {
    let context = "list Share request moderation events";
    let limit = page_size(limit);
    let cursor = parse_cursor(cursor)?;
    let sql = format!(
        "SELECT e.id, e.request_id, e.created_ms, e.category, u.email_normalized, e.model,
                e.counted, e.revoked_ms IS NOT NULL
         FROM request_moderation_events e
         LEFT JOIN users u ON u.id = e.user_id
         WHERE e.share_id = ?1 AND e.action = 'blocked' AND e.mode = 'enforce' {}
         ORDER BY e.created_ms DESC, e.id DESC LIMIT {}",
        keyset(cursor, 2),
        limit + 1
    );
    let mut values = vec![crate::db::types::Value::Text(share_id.to_string())];
    if let Some((ms, id)) = cursor {
        values.push(crate::db::types::Value::Integer(ms));
        values.push(crate::db::types::Value::Integer(id));
    }
    let mut statement = conn.prepare(&sql).map_err(db_error(context))?;
    let items = statement
        .query_map(params_from_iter(values), |row| {
            let email: Option<String> = row.get(4)?;
            Ok(ShareEvent {
                id: row.get(0)?,
                request_id: row.get(1)?,
                created_ms: row.get(2)?,
                category: row.get(3)?,
                account: email.as_deref().map(crate::store::mask_email),
                model: row.get(5)?,
                counted: row.get(6)?,
                revoked: row.get(7)?,
            })
        })
        .map_err(db_error(context))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error(context))?;
    Ok(finish(items, limit, |e| (e.created_ms, e.id)))
}

// ------------------------------------------------------------- account view

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnEvent {
    pub id: i64,
    pub request_id: String,
    pub created_ms: i64,
    pub category: String,
    pub model: Option<String>,
    pub share_name: Option<String>,
    pub counted: bool,
    pub revoked_ms: Option<i64>,
    pub appeal_ms: Option<i64>,
    pub appeal_resolution: Option<String>,
    pub appeal_resolved_ms: Option<i64>,
    pub can_appeal: bool,
}

fn own_event(row: &Row<'_>, now_ms: i64) -> crate::db::Result<OwnEvent> {
    let created_ms: i64 = row.get(2)?;
    let revoked_ms: Option<i64> = row.get(7)?;
    let appeal_ms: Option<i64> = row.get(8)?;
    Ok(OwnEvent {
        id: row.get(0)?,
        request_id: row.get(1)?,
        created_ms,
        category: row.get(3)?,
        model: row.get(4)?,
        share_name: row.get(5)?,
        counted: row.get(6)?,
        revoked_ms,
        appeal_ms,
        appeal_resolution: row.get(9)?,
        appeal_resolved_ms: row.get(10)?,
        can_appeal: revoked_ms.is_none()
            && appeal_ms.is_none()
            && now_ms - created_ms < APPEAL_WINDOW_MS,
    })
}

const OWN_COLUMNS: &str = "e.id, e.request_id, e.created_ms, e.category, e.model, e.share_name,
    e.counted, e.revoked_ms, e.appeal_ms, e.appeal_resolution, e.appeal_resolved_ms";

pub fn own_list(
    conn: &Connection,
    user_id: &str,
    cursor: Option<&str>,
    limit: Option<usize>,
    now_ms: i64,
) -> Result<Page<OwnEvent>, AppError> {
    let context = "list own request moderation events";
    let limit = page_size(limit);
    let cursor = parse_cursor(cursor)?;
    let sql = format!(
        "SELECT {OWN_COLUMNS} FROM request_moderation_events e
         WHERE e.user_id = ?1 AND e.action = 'blocked' AND e.mode = 'enforce' {}
         ORDER BY e.created_ms DESC, e.id DESC LIMIT {}",
        keyset(cursor, 2),
        limit + 1
    );
    let mut values = vec![crate::db::types::Value::Text(user_id.to_string())];
    if let Some((ms, id)) = cursor {
        values.push(crate::db::types::Value::Integer(ms));
        values.push(crate::db::types::Value::Integer(id));
    }
    let mut statement = conn.prepare(&sql).map_err(db_error(context))?;
    let items = statement
        .query_map(params_from_iter(values), |row| own_event(row, now_ms))
        .map_err(db_error(context))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error(context))?;
    Ok(finish(items, limit, |e| (e.created_ms, e.id)))
}

/// Files the account's one appeal on its own enforced block.
pub fn appeal(
    conn: &Connection,
    user_id: &str,
    id: i64,
    note: &str,
    now_ms: i64,
) -> Result<OwnEvent, AppError> {
    let context = "appeal request moderation event";
    let note = note.trim();
    if note.is_empty() || note.chars().count() > MAX_REASON_CHARS {
        return Err(invalid(
            "request_moderation_reason_invalid",
            "note must be 1-500 characters",
            Value::Null,
        ));
    }
    let tx = begin(conn, context)?;
    let sql = format!(
        "SELECT {OWN_COLUMNS} FROM request_moderation_events e
         WHERE e.id = ?1 AND e.user_id = ?2 AND e.action = 'blocked' AND e.mode = 'enforce'"
    );
    // Someone else's event reads as missing.
    let event = tx
        .query_row(&sql, params![id, user_id], |row| own_event(row, now_ms))
        .optional()
        .map_err(db_error(context))?
        .ok_or_else(|| AppError::NotFound("event not found".into()))?;
    if !event.can_appeal {
        return Err(invalid(
            "request_moderation_appeal_closed",
            "this event cannot be appealed",
            Value::Null,
        ));
    }
    tx.execute(
        "UPDATE request_moderation_events
         SET appeal_ms = ?1, appeal_note = ?2, version = version + 1
         WHERE id = ?3 AND appeal_ms IS NULL",
        params![now_ms, note, id],
    )
    .map_err(db_error(context))?;
    let event = tx
        .query_row(&sql, params![id, user_id], |row| own_event(row, now_ms))
        .map_err(db_error(context))?;
    tx.commit().map_err(db_error(context))?;
    Ok(event)
}

// ------------------------------------------------------------------- replay

/// Sealed evidence of recent events that hit `rule_id`, newest first.
pub fn replay_candidates(
    conn: &Connection,
    rule_id: i64,
    now_ms: i64,
) -> Result<Vec<(i64, String, i64, String, (String, String, i64))>, AppError> {
    let context = "load request moderation replay evidence";
    let mut statement = conn
        .prepare(&format!(
            "SELECT e.id, e.request_id, e.created_ms, e.action, v.ciphertext, v.nonce, v.key_version
             FROM request_moderation_events e
             JOIN request_moderation_evidence v ON v.event_id = e.id
             WHERE e.created_ms >= ?2
               AND e.id IN (SELECT event_id FROM request_moderation_event_hits
                            WHERE rule_id = ?1 AND created_ms >= ?2)
             ORDER BY e.created_ms DESC, e.id DESC LIMIT {MAX_REPLAY_EVENTS}"
        ))
        .map_err(db_error(context))?;
    statement
        .query_map(params![rule_id, now_ms - 30 * DAY_MS], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                (row.get(4)?, row.get(5)?, row.get(6)?),
            ))
        })
        .map_err(db_error(context))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error(context))
}
