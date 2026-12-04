//! HTTP endpoints for request moderation:
//! * `/v1/admin/request-moderation/*`: settings, events, rules, categories
//!   and samples (Router admins);
//! * `/v1/shares/:share_id/moderation-events`: blocks on one Share (its
//!   manager or an admin);
//! * `/v1/me/moderation-events`: the caller's own blocks and appeals.
//!
//! Every admin write is audited and followed by a snapshot reload, so the
//! change is live on this instance at once (others pick it up within one
//! flush interval).

use std::collections::HashMap;
use std::net::SocketAddr;

use axum::{
    Json, Router,
    extract::{ConnectInfo, Path, Query, State},
    http::{HeaderMap, header},
    response::IntoResponse,
    routing::{get, post, put},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use zeroize::Zeroizing;

use super::builtin::BUILTIN_RULES;
use super::events::{self, AdminFilter, Resolution};
use super::manage::{self, CategoryDraft, CategoryUpdate, Expect, RuleDraft, invalid};
use super::normalize::{normalize, truncate_head_tail};
use super::redact::Evidence;
use super::rules::{RuleDef, RuleSet, RuleStatus, Span, Tier};
use super::samples::{BUILTIN_SAMPLES, local_outcome};
use super::store::{self as mstore, RuleRow, SettingsUpdate};
use super::{GUARD_KEY_AAD, GuardScope, Mode, ModerationRuntime, evidence_aad, sample_aad};
use crate::models::AuthSession;
use crate::{ServerState, db::Connection, error::AppError};

const NO_STORE: [(header::HeaderName, &str); 1] = [(header::CACHE_CONTROL, "private, no-store")];
const MAX_GUARD_URL_CHARS: usize = 512;
const MAX_GUARD_MODEL_CHARS: usize = 128;
const MAX_GUARD_KEY_CHARS: usize = 1024;
/// Try-it input limit; matching itself only reads the head and tail.
const MAX_TEST_TEXT_BYTES: usize = 256 * 1024;
const MAX_REPLAY_ITEMS: usize = 50;

pub fn router() -> Router<ServerState> {
    const ADMIN: &str = "/v1/admin/request-moderation";
    Router::new()
        .route(
            &format!("{ADMIN}/settings"),
            get(get_settings).put(put_settings),
        )
        .route(&format!("{ADMIN}/settings/test"), post(test_settings))
        .route(&format!("{ADMIN}/events"), get(list_events))
        .route(
            &format!("{ADMIN}/events/revoke-by-rule"),
            post(revoke_by_rule),
        )
        .route(&format!("{ADMIN}/events/:id"), get(get_event))
        .route(&format!("{ADMIN}/events/:id/evidence"), get(get_evidence))
        .route(&format!("{ADMIN}/events/:id/revoke"), post(revoke_event))
        .route(&format!("{ADMIN}/events/:id/appeal"), post(resolve_appeal))
        .route(
            &format!("{ADMIN}/categories"),
            get(list_categories).post(create_category),
        )
        .route(
            &format!("{ADMIN}/categories/:key"),
            put(update_category).delete(delete_category),
        )
        .route(&format!("{ADMIN}/rules"), get(list_rules).post(create_rule))
        .route(&format!("{ADMIN}/rules/test"), post(test_rules))
        .route(&format!("{ADMIN}/rules/check-samples"), post(check_samples))
        .route(
            &format!("{ADMIN}/rules/:id"),
            put(update_rule).delete(delete_rule),
        )
        .route(&format!("{ADMIN}/rules/:id/status"), post(set_rule_status))
        .route(
            &format!("{ADMIN}/rules/:id/restore-default"),
            post(restore_default),
        )
        .route(
            &format!("{ADMIN}/rules/:id/adopt-builtin"),
            post(adopt_builtin),
        )
        .route(&format!("{ADMIN}/rules/:id/revisions"), get(list_revisions))
        .route(&format!("{ADMIN}/rules/:id/rollback"), post(rollback_rule))
        .route(&format!("{ADMIN}/rules/:id/replay"), post(replay_rule))
        .route(
            &format!("{ADMIN}/samples"),
            get(list_samples).post(create_sample),
        )
        .route(
            &format!("{ADMIN}/samples/:id"),
            axum::routing::delete(delete_sample),
        )
        .route("/v1/shares/:share_id/moderation-events", get(share_events))
        .route("/v1/me/moderation-events", get(own_events))
        .route("/v1/me/moderation-events/:id/appeal", post(appeal_event))
}

// ------------------------------------------------------------------ helpers

fn not_found(code: &'static str, message: &str, details: Value) -> AppError {
    AppError::Coded {
        status: axum::http::StatusCode::NOT_FOUND,
        code,
        message: message.to_string(),
        details,
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

struct Admin {
    session: AuthSession,
    ip: Option<String>,
}

impl Admin {
    fn email(&self) -> &str {
        &self.session.email
    }

    fn audit(&self, conn: &Connection, action: &str, payload: Value) -> Result<(), AppError> {
        crate::store::record_admin_audit_tx(
            conn,
            Some(&self.session.email),
            action,
            Some(&payload),
            self.ip.as_deref(),
        )
    }
}

async fn admin(
    state: &ServerState,
    headers: &HeaderMap,
    peer: SocketAddr,
) -> Result<Admin, AppError> {
    let session = crate::api::require_admin_session(state, headers).await?;
    let ip = crate::client_meta::extract_client_metadata(headers, peer).ip;
    Ok(Admin { session, ip })
}

async fn signed_in(state: &ServerState, headers: &HeaderMap) -> Result<AuthSession, AppError> {
    crate::api::resolve_router_session(state, headers)
        .await?
        .ok_or_else(|| AppError::Unauthorized("login required".into()))
}

/// Applies a write on this instance. A failed reload is logged; the
/// flusher retries within one interval because the stored version moved.
async fn reload(state: &ServerState) {
    if let Err(error) = state.request_moderation.reload(&state.store).await {
        tracing::warn!(%error, "reload request moderation after a write failed");
    }
}

fn trimmed_reason(reason: &str) -> Result<String, AppError> {
    let reason = reason.trim();
    if reason.chars().count() > events::MAX_REASON_CHARS {
        return Err(invalid(
            "request_moderation_reason_too_long",
            "reason must be at most 500 characters",
            json!({ "max": events::MAX_REASON_CHARS }),
        ));
    }
    Ok(reason.to_string())
}

/// UTF-16 offsets of byte ranges in `text`, for the browser to highlight.
fn utf16_span(text: &str, span: Span) -> (usize, usize) {
    let start = text[..span.start].encode_utf16().count();
    let len = text[span.start..span.end].encode_utf16().count();
    (start, start + len)
}

fn category_names(snapshot: &super::Snapshot) -> HashMap<String, String> {
    snapshot
        .categories
        .iter()
        .map(|c| (c.key.clone(), c.name.clone()))
        .collect()
}

// ----------------------------------------------------------------- settings

fn settings_view(runtime: &ModerationRuntime) -> Value {
    let snap = runtime.snapshot();
    let s = &snap.settings;
    json!({
        "mode": s.mode,
        "guardUrl": s.guard_url,
        "guardModel": s.guard_model,
        "guardKeySet": s.guard_key.is_some(),
        "guardKeyError": snap.guard_key_error,
        "guardScope": s.guard_scope,
        "timeoutMs": s.guard_timeout_ms,
        "concurrency": s.guard_concurrency,
        "revision": s.revision,
        "rulesetVersion": s.ruleset_version,
        "updatedBy": s.updated_by,
        "updatedMs": s.updated_ms,
        "metrics": runtime.metrics.to_json(),
        "breakerOpen": runtime.guard_client().is_breaker_open(),
        "ruleErrors": snap.rule_errors.len(),
    })
}

async fn get_settings(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
) -> Result<impl IntoResponse, AppError> {
    admin(&state, &headers, peer).await?;
    Ok((NO_STORE, Json(settings_view(&state.request_moderation))))
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum KeyAction {
    Keep,
    Set,
    Clear,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SettingsInput {
    expected_revision: i64,
    mode: Mode,
    guard_url: String,
    guard_model: String,
    guard_key_action: KeyAction,
    #[serde(default)]
    guard_key: Option<String>,
    guard_scope: GuardScope,
    timeout_ms: i64,
    concurrency: i64,
}

/// Checks the guard endpoint fields. Both empty disables the guard model.
fn check_guard_fields(url: &str, model: &str, timeout_ms: i64) -> Result<(), AppError> {
    let bad = |field: &str, message: &str| {
        invalid(
            "request_moderation_settings_invalid",
            message.to_string(),
            json!({ "field": field }),
        )
    };
    if url.chars().count() > MAX_GUARD_URL_CHARS {
        return Err(bad("guardUrl", "URL must be at most 512 characters"));
    }
    if !url.is_empty() {
        let parsed = reqwest::Url::parse(url).map_err(|_| bad("guardUrl", "URL is not valid"))?;
        if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
            return Err(bad("guardUrl", "URL must be http or https"));
        }
    }
    if model.chars().count() > MAX_GUARD_MODEL_CHARS {
        return Err(bad("guardModel", "model must be at most 128 characters"));
    }
    if url.is_empty() != model.is_empty() {
        return Err(bad(
            if url.is_empty() {
                "guardUrl"
            } else {
                "guardModel"
            },
            "set both the URL and the model, or neither",
        ));
    }
    if !(200..=10_000).contains(&timeout_ms) {
        return Err(bad("timeoutMs", "timeout must be 200-10000 ms"));
    }
    Ok(())
}

fn check_key(key: &str) -> Result<(), AppError> {
    if key.is_empty()
        || key.chars().count() > MAX_GUARD_KEY_CHARS
        || key.chars().any(char::is_control)
    {
        return Err(invalid(
            "request_moderation_settings_invalid",
            "API key must be 1-1024 printable characters",
            json!({ "field": "guardKey" }),
        ));
    }
    Ok(())
}

async fn put_settings(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(input): Json<SettingsInput>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let url = input.guard_url.trim().to_string();
    let model = input.guard_model.trim().to_string();
    check_guard_fields(&url, &model, input.timeout_ms)?;
    if !(1..=256).contains(&input.concurrency) {
        return Err(invalid(
            "request_moderation_settings_invalid",
            "concurrency must be 1-256",
            json!({ "field": "concurrency" }),
        ));
    }
    let runtime = &state.request_moderation;
    let guard_key = match input.guard_key_action {
        KeyAction::Keep => None,
        KeyAction::Clear => Some(None),
        KeyAction::Set => {
            let key = Zeroizing::new(input.guard_key.as_deref().unwrap_or("").trim().to_string());
            check_key(&key)?;
            let (ciphertext, nonce) = runtime.ring().seal(&key, GUARD_KEY_AAD)?;
            Some(Some((ciphertext, nonce, runtime.ring().version)))
        }
    };
    let update = SettingsUpdate {
        mode: input.mode,
        guard_url: url.clone(),
        guard_model: model.clone(),
        guard_key,
        guard_scope: input.guard_scope,
        guard_timeout_ms: input.timeout_ms,
        guard_concurrency: input.concurrency,
    };
    {
        let conn = state.store.conn.lock().await;
        let before = mstore::load_settings(&conn)?;
        // The saved key belongs to the saved endpoint (the same rule as
        // "test connection"): a new URL needs a new key, or none.
        if matches!(input.guard_key_action, KeyAction::Keep)
            && before.guard_key.is_some()
            && before.guard_url.trim() != url
        {
            return Err(invalid(
                "request_moderation_guard_key_url_changed",
                "the guard URL changed: enter the key for the new URL, or clear the key",
                json!({ "field": "guardKey" }),
            ));
        }
        if !mstore::save_settings(
            &conn,
            &update,
            input.expected_revision,
            admin.email(),
            now_ms(),
        )? {
            return Err(manage::conflict("settings", before.revision));
        }
        admin.audit(
            &conn,
            "request_moderation.settings_update",
            json!({
                "before": {
                    "mode": before.mode,
                    "guardUrl": before.guard_url,
                    "guardModel": before.guard_model,
                    "guardKeySet": before.guard_key.is_some(),
                    "guardScope": before.guard_scope,
                    "timeoutMs": before.guard_timeout_ms,
                    "concurrency": before.guard_concurrency,
                },
                "after": {
                    "mode": input.mode,
                    "guardUrl": url,
                    "guardModel": model,
                    "guardKeyAction": match input.guard_key_action {
                        KeyAction::Keep => "keep",
                        KeyAction::Set => "set",
                        KeyAction::Clear => "clear",
                    },
                    "guardScope": input.guard_scope,
                    "timeoutMs": input.timeout_ms,
                    "concurrency": input.concurrency,
                },
            }),
        )?;
    }
    reload(&state).await;
    Ok((NO_STORE, Json(settings_view(runtime))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TestInput {
    guard_url: String,
    guard_model: String,
    /// Omitted: use the saved key when the URL is the saved one.
    #[serde(default)]
    guard_key: Option<String>,
    /// Test without any key, as the settings will be once the key is
    /// cleared.
    #[serde(default)]
    no_key: bool,
    timeout_ms: i64,
}

/// "Test connection" with unsaved values. Sends one fixed benign prompt.
async fn test_settings(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(input): Json<TestInput>,
) -> Result<impl IntoResponse, AppError> {
    admin(&state, &headers, peer).await?;
    let url = input.guard_url.trim();
    let model = input.guard_model.trim();
    check_guard_fields(url, model, input.timeout_ms)?;
    if url.is_empty() {
        return Err(invalid(
            "request_moderation_settings_invalid",
            "set the URL and the model first",
            json!({ "field": "guardUrl" }),
        ));
    }
    let runtime = &state.request_moderation;
    let key = match input.guard_key.as_deref().map(str::trim) {
        Some(key) if !key.is_empty() => {
            check_key(key)?;
            Some(Zeroizing::new(key.to_string()))
        }
        _ if input.no_key => None,
        // The saved key is only sent to the saved endpoint.
        _ => {
            let snap = runtime.snapshot();
            if snap.settings.guard_url.trim() == url {
                snap.guard.as_ref().and_then(|g| g.api_key.clone())
            } else {
                None
            }
        }
    };
    let config = ModerationRuntime::draft_guard_config(url, model, key, input.timeout_ms);
    let body = match runtime.guard_client().test(&config).await {
        Ok((verdict, latency)) => json!({ "ok": true, "verdict": verdict, "latencyMs": latency }),
        Err(error) => json!({ "ok": false, "error": error }),
    };
    Ok((NO_STORE, Json(body)))
}

// ------------------------------------------------------------------- events

async fn list_events(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Query(filter): Query<AdminFilter>,
) -> Result<impl IntoResponse, AppError> {
    admin(&state, &headers, peer).await?;
    let page = {
        let conn = state.store.conn.lock().await;
        events::admin_list(&conn, &filter)?
    };
    Ok((NO_STORE, Json(page)))
}

async fn get_event(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, AppError> {
    admin(&state, &headers, peer).await?;
    let event = {
        let conn = state.store.conn.lock().await;
        events::admin_event_by_id(&conn, id)?
    };
    Ok((NO_STORE, Json(event)))
}

/// Decrypts an event's redacted evidence. Every view is audited.
async fn get_evidence(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let sealed = {
        let conn = state.store.conn.lock().await;
        let sealed = events::sealed_evidence(&conn, id)?;
        admin.audit(
            &conn,
            "request_moderation.evidence_view",
            json!({ "eventId": id, "found": sealed.is_some() }),
        )?;
        sealed
    };
    let Some((request_id, (ciphertext, nonce, version))) = sealed else {
        return Err(not_found(
            "request_moderation_evidence_expired",
            "evidence expired or was never stored",
            json!({ "eventId": id }),
        ));
    };
    let plain = state
        .request_moderation
        .ring()
        .open(&ciphertext, &nonce, &evidence_aad(&request_id), version)
        .map_err(|error| {
            tracing::warn!(event_id = id, %error, "open request moderation evidence failed");
            AppError::coded_conflict(
                "request_moderation_evidence_unreadable",
                "evidence could not be decrypted",
                json!({ "eventId": id }),
            )
        })?;
    let evidence: Evidence = serde_json::from_str(&plain).unwrap_or_default();
    Ok((
        NO_STORE,
        Json(json!({ "eventId": id, "evidence": evidence })),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RevokeInput {
    expected_version: i64,
    #[serde(default)]
    reason: String,
}

async fn revoke_event(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
    Json(input): Json<RevokeInput>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let reason = trimmed_reason(&input.reason)?;
    let after = {
        let conn = state.store.conn.lock().await;
        let (before, after) = events::revoke(
            &conn,
            id,
            input.expected_version,
            &reason,
            admin.email(),
            now_ms(),
        )?;
        admin.audit(
            &conn,
            "request_moderation.event_revoke",
            json!({ "eventId": id, "reason": reason, "wasCounted": before.counted }),
        )?;
        after
    };
    Ok((NO_STORE, Json(after)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ResolveInput {
    expected_version: i64,
    resolution: Resolution,
    #[serde(default)]
    reason: String,
}

async fn resolve_appeal(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
    Json(input): Json<ResolveInput>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let reason = trimmed_reason(&input.reason)?;
    let after = {
        let conn = state.store.conn.lock().await;
        let (_, after) = events::resolve_appeal(
            &conn,
            id,
            input.expected_version,
            input.resolution,
            &reason,
            admin.email(),
            now_ms(),
        )?;
        admin.audit(
            &conn,
            "request_moderation.appeal_resolve",
            json!({ "eventId": id, "resolution": after.appeal_resolution, "reason": reason }),
        )?;
        after
    };
    Ok((NO_STORE, Json(after)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RevokeByRuleInput {
    rule_id: i64,
    from_ms: i64,
    to_ms: i64,
    #[serde(default)]
    reason: String,
    /// False: only count what would be revoked.
    #[serde(default)]
    confirm: bool,
}

/// Bulk revoke after a bad rule: preview first, then confirm.
async fn revoke_by_rule(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(input): Json<RevokeByRuleInput>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    if input.from_ms >= input.to_ms {
        return Err(invalid(
            "request_moderation_range_invalid",
            "the start must be before the end",
            Value::Null,
        ));
    }
    let reason = trimmed_reason(&input.reason)?;
    let conn = state.store.conn.lock().await;
    if !input.confirm {
        let (total, counted) =
            events::count_by_rule(&conn, input.rule_id, input.from_ms, input.to_ms)?;
        return Ok((
            NO_STORE,
            Json(json!({ "preview": true, "total": total, "counted": counted })),
        ));
    }
    let revoked = events::revoke_by_rule(
        &conn,
        input.rule_id,
        input.from_ms,
        input.to_ms,
        &reason,
        admin.email(),
        now_ms(),
    )?;
    admin.audit(
        &conn,
        "request_moderation.event_revoke_by_rule",
        json!({
            "ruleId": input.rule_id,
            "fromMs": input.from_ms,
            "toMs": input.to_ms,
            "reason": reason,
            "revoked": revoked,
        }),
    )?;
    Ok((
        NO_STORE,
        Json(json!({ "preview": false, "revoked": revoked })),
    ))
}

// --------------------------------------------------------------- categories

fn categories_view(state: &ServerState) -> Value {
    let snap = state.request_moderation.snapshot();
    let mut rule_counts: HashMap<&str, usize> = HashMap::new();
    for rule in &snap.rules.rules {
        *rule_counts.entry(rule.def.category.as_str()).or_default() += 1;
    }
    let items: Vec<Value> = snap
        .categories
        .iter()
        .map(|c| {
            json!({
                "key": c.key,
                "name": c.name,
                "builtin": c.builtin,
                "mode": c.mode,
                "effectiveMode": snap.effective_mode(&c.key),
                "modelBlockable": c.model_blockable,
                "guardCategory": c.guard_category,
                "sort": c.sort,
                "revision": c.revision,
                "liveRules": rule_counts.get(c.key.as_str()).copied().unwrap_or(0),
            })
        })
        .collect();
    json!({ "items": items })
}

async fn list_categories(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
) -> Result<impl IntoResponse, AppError> {
    admin(&state, &headers, peer).await?;
    Ok((NO_STORE, Json(categories_view(&state))))
}

async fn create_category(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(input): Json<CategoryDraft>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    {
        let conn = state.store.conn.lock().await;
        manage::create_category(&conn, &input, now_ms())?;
        admin.audit(
            &conn,
            "request_moderation.category_create",
            json!({ "key": input.key.trim().to_ascii_lowercase(), "name": input.name.trim() }),
        )?;
    }
    reload(&state).await;
    Ok((NO_STORE, Json(categories_view(&state))))
}

async fn update_category(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(key): Path<String>,
    Json(input): Json<CategoryUpdate>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    {
        let conn = state.store.conn.lock().await;
        let (before, after) = manage::update_category(&conn, &key, &input, now_ms())?;
        admin.audit(
            &conn,
            "request_moderation.category_update",
            json!({ "key": key, "before": before, "after": after }),
        )?;
    }
    reload(&state).await;
    Ok((NO_STORE, Json(categories_view(&state))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExpectedRevision {
    expected_revision: i64,
}

async fn delete_category(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(key): Path<String>,
    Query(query): Query<ExpectedRevision>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    {
        let conn = state.store.conn.lock().await;
        manage::delete_category(&conn, &key, query.expected_revision, now_ms())?;
        admin.audit(
            &conn,
            "request_moderation.category_delete",
            json!({ "key": key }),
        )?;
    }
    reload(&state).await;
    Ok((NO_STORE, Json(categories_view(&state))))
}

// -------------------------------------------------------------------- rules

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RuleView {
    id: i64,
    key: String,
    name: String,
    category: String,
    tier: Tier,
    status: RuleStatus,
    revision: i64,
    #[serde(rename = "match")]
    spec: super::rules::MatchSpec,
    exclusions: super::rules::Exclusions,
    note: String,
    source: String,
    builtin: bool,
    builtin_modified: bool,
    /// The shipped definition is newer than the one this rule started from.
    builtin_update: bool,
    /// The shipped definition, for "restore default" and diffs.
    shipped: Option<Value>,
    error: Option<String>,
    updated_by: Option<String>,
    created_ms: i64,
    updated_ms: i64,
    stats: Option<manage::RuleStats>,
    revoke_rate: i64,
}

fn rule_view(row: RuleRow, error: Option<String>, stats: Option<manage::RuleStats>) -> RuleView {
    let shipped = BUILTIN_RULES.iter().find(|b| b.db_key() == row.def.key);
    let builtin_update = match (shipped, row.builtin_revision) {
        (Some(b), Some(from)) => row.builtin_modified && b.revision > from,
        _ => false,
    };
    let revoke_rate = stats
        .as_ref()
        .map(manage::RuleStats::revoke_rate)
        .unwrap_or(0);
    RuleView {
        id: row.def.id,
        key: row.def.key,
        name: row.def.name,
        category: row.def.category,
        tier: row.def.tier,
        status: row.def.status,
        revision: row.def.revision,
        spec: row.def.spec,
        exclusions: row.def.exclusions,
        note: row.note,
        source: row.source,
        builtin: row.builtin_revision.is_some(),
        builtin_modified: row.builtin_modified,
        builtin_update,
        shipped: shipped.map(|b| {
            json!({
                "revision": b.revision,
                "name": b.name,
                "tier": b.tier,
                "match": b.spec(),
                "exclusions": b.exclusions(),
                "note": b.note,
            })
        }),
        error: error.or(row.compile_error).or(row.parse_error),
        updated_by: row.updated_by,
        created_ms: row.created_ms,
        updated_ms: row.updated_ms,
        stats,
        revoke_rate,
    }
}

async fn list_rules(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
) -> Result<impl IntoResponse, AppError> {
    admin(&state, &headers, peer).await?;
    let runtime = &state.request_moderation;
    let snap = runtime.snapshot();
    let pending = runtime.pending_counts();
    let (rows, mut stats) = {
        let conn = state.store.conn.lock().await;
        (
            mstore::load_rules(&conn)?,
            manage::rule_stats(&conn, now_ms(), &pending)?,
        )
    };
    let guard_stats = stats.remove(&super::GUARD_RULE_ID);
    let items: Vec<RuleView> = rows
        .into_iter()
        .map(|row| {
            let id = row.def.id;
            rule_view(row, snap.rule_errors.get(&id).cloned(), stats.remove(&id))
        })
        .collect();
    Ok((
        NO_STORE,
        Json(json!({
            "items": items,
            "guardStats": guard_stats,
            "rulesetVersion": snap.settings.ruleset_version,
            "maxRules": super::rules::MAX_RULES,
        })),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RuleInput {
    rule: RuleDraft,
    /// Save straight to active, skipping the trial period.
    #[serde(default)]
    activate: bool,
}

async fn create_rule(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(input): Json<RuleInput>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let row = {
        let conn = state.store.conn.lock().await;
        let row = manage::create_rule(&conn, &input.rule, input.activate, admin.email(), now_ms())?;
        admin.audit(
            &conn,
            "request_moderation.rule_create",
            json!({ "ruleId": row.def.id, "after": mstore::rule_snapshot(&row) }),
        )?;
        row
    };
    reload(&state).await;
    Ok((NO_STORE, Json(rule_view(row, None, None))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RuleUpdateInput {
    expected_revision: i64,
    rule: RuleDraft,
    #[serde(default)]
    activate: bool,
}

/// Runs a rule write that returns (before, after), audits and reloads.
async fn rule_write(
    state: &ServerState,
    admin: &Admin,
    action: &str,
    write: impl FnOnce(&Connection, &str, i64) -> Result<(RuleRow, RuleRow), AppError>,
) -> Result<RuleView, AppError> {
    let after = {
        let conn = state.store.conn.lock().await;
        let (before, after) = write(&conn, admin.email(), now_ms())?;
        admin.audit(
            &conn,
            action,
            json!({
                "ruleId": after.def.id,
                "before": mstore::rule_snapshot(&before),
                "after": mstore::rule_snapshot(&after),
            }),
        )?;
        after
    };
    reload(state).await;
    let error = state
        .request_moderation
        .snapshot()
        .rule_errors
        .get(&after.def.id)
        .cloned();
    Ok(rule_view(after, error, None))
}

async fn update_rule(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
    Json(input): Json<RuleUpdateInput>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let view = rule_write(
        &state,
        &admin,
        "request_moderation.rule_update",
        |conn, actor, now| {
            manage::update_rule(
                conn,
                id,
                input.expected_revision,
                &input.rule,
                input.activate,
                actor,
                now,
            )
        },
    )
    .await?;
    Ok((NO_STORE, Json(view)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StatusInput {
    expected_revision: i64,
    status: RuleStatus,
}

async fn set_rule_status(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
    Json(input): Json<StatusInput>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let view = rule_write(
        &state,
        &admin,
        "request_moderation.rule_status",
        |conn, actor, now| {
            manage::set_rule_status(conn, id, input.expected_revision, input.status, actor, now)
        },
    )
    .await?;
    Ok((NO_STORE, Json(view)))
}

async fn delete_rule(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
    Query(query): Query<ExpectedRevision>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    {
        let conn = state.store.conn.lock().await;
        let before =
            manage::delete_rule(&conn, id, query.expected_revision, admin.email(), now_ms())?;
        admin.audit(
            &conn,
            "request_moderation.rule_delete",
            json!({ "ruleId": id, "before": mstore::rule_snapshot(&before) }),
        )?;
    }
    reload(&state).await;
    Ok((NO_STORE, Json(json!({ "deleted": id }))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RevisionInput {
    expected_revision: i64,
}

async fn restore_default(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
    Json(input): Json<RevisionInput>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let view = rule_write(
        &state,
        &admin,
        "request_moderation.rule_restore_default",
        |conn, actor, now| {
            manage::reset_builtin(
                conn,
                id,
                input.expected_revision,
                "restore_default",
                actor,
                now,
            )
        },
    )
    .await?;
    Ok((NO_STORE, Json(view)))
}

async fn adopt_builtin(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
    Json(input): Json<RevisionInput>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let view = rule_write(
        &state,
        &admin,
        "request_moderation.rule_adopt_builtin",
        |conn, actor, now| {
            manage::reset_builtin(
                conn,
                id,
                input.expected_revision,
                "adopt_builtin",
                actor,
                now,
            )
        },
    )
    .await?;
    Ok((NO_STORE, Json(view)))
}

async fn list_revisions(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, AppError> {
    admin(&state, &headers, peer).await?;
    let revisions = {
        let conn = state.store.conn.lock().await;
        manage::list_revisions(&conn, id)?
    };
    let items: Vec<Value> = revisions
        .into_iter()
        .map(|r| {
            json!({
                "revision": r.revision,
                "action": r.action,
                "snapshot": r.snapshot,
                "actor": r.actor,
                "createdMs": r.created_ms,
            })
        })
        .collect();
    Ok((NO_STORE, Json(json!({ "items": items }))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RollbackInput {
    expected_revision: i64,
    target_revision: i64,
}

async fn rollback_rule(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
    Json(input): Json<RollbackInput>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let view = rule_write(
        &state,
        &admin,
        "request_moderation.rule_rollback",
        |conn, actor, now| {
            manage::rollback_rule(
                conn,
                id,
                input.expected_revision,
                input.target_revision,
                actor,
                now,
            )
        },
    )
    .await?;
    Ok((NO_STORE, Json(view)))
}

// --------------------------------------------------------------- rule tools

/// Compiles one unsaved rule as an active rule. `id` keeps the edited
/// rule's identity so it replaces the stored one in comparisons.
fn compile_draft(conn: &Connection, draft: &RuleDraft, id: i64) -> Result<RuleDef, AppError> {
    let mut def = draft.to_def(conn)?;
    def.id = id;
    def.key = format!("draft:{id}");
    def.status = RuleStatus::Active;
    let (_, errors) = RuleSet::compile(0, vec![def.clone()]);
    if let Some((_, error)) = errors.first() {
        return Err(manage::rule_invalid(error));
    }
    Ok(def)
}

/// The live rule definitions, with `replace` swapped in for its id (or
/// appended when it is new).
fn defs_with(snapshot: &super::Snapshot, replace: Option<&RuleDef>) -> Vec<RuleDef> {
    let mut defs: Vec<RuleDef> = snapshot.rules.rules.iter().map(|r| r.def.clone()).collect();
    if let Some(draft) = replace {
        match defs.iter_mut().find(|d| d.id == draft.id) {
            Some(slot) => *slot = draft.clone(),
            None => defs.push(draft.clone()),
        }
    }
    defs
}

async fn compile_blocking(defs: Vec<RuleDef>) -> Result<RuleSet, AppError> {
    tokio::task::spawn_blocking(move || RuleSet::compile(0, defs).0)
        .await
        .map_err(|error| AppError::Internal(format!("compile moderation rules: {error}")))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TestRulesInput {
    text: String,
    /// Test only this unsaved rule. Omitted: every live rule, trial included.
    #[serde(default)]
    rule: Option<RuleDraft>,
}

/// "Try it": what the rules find in a text, with highlight offsets into the
/// normalized text the rules actually see.
async fn test_rules(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(input): Json<TestRulesInput>,
) -> Result<impl IntoResponse, AppError> {
    admin(&state, &headers, peer).await?;
    if input.text.len() > MAX_TEST_TEXT_BYTES {
        return Err(invalid(
            "request_moderation_text_too_long",
            "text must be at most 256 KiB",
            json!({ "maxBytes": MAX_TEST_TEXT_BYTES }),
        ));
    }
    let snap = state.request_moderation.snapshot();
    let drafted;
    let set: &RuleSet = match &input.rule {
        Some(draft) => {
            let def = {
                let conn = state.store.conn.lock().await;
                compile_draft(&conn, draft, 0)?
            };
            drafted = compile_blocking(vec![def]).await?;
            &drafted
        }
        None => &snap.rules,
    };
    let (cut, truncated) = truncate_head_tail(&input.text);
    let norm = normalize(&cut);
    let names = category_names(&snap);
    let mut outcome = Expect::Allow;
    let hits: Vec<Value> = set
        .evaluate(&norm)
        .into_iter()
        .map(|hit| {
            let def = &set.rules[hit.rule].def;
            let counts = hit.matched() && def.status != RuleStatus::Disabled;
            if counts && def.status == RuleStatus::Active {
                match def.tier {
                    Tier::Strict => outcome = Expect::Block,
                    Tier::Signal if outcome == Expect::Allow => outcome = Expect::Signal,
                    Tier::Signal => {}
                }
            }
            let spans: Vec<Value> = hit
                .spans
                .iter()
                .map(|s| {
                    let (start, end) = utf16_span(&norm, *s);
                    json!({ "start": start, "end": end })
                })
                .collect();
            let excluded: Vec<Value> = hit
                .excluded
                .iter()
                .map(|(s, by)| {
                    let (start, end) = utf16_span(&norm, *s);
                    json!({ "start": start, "end": end, "by": by })
                })
                .collect();
            json!({
                "ruleId": def.id,
                "ruleName": def.name,
                "category": def.category,
                "categoryName": names.get(&def.category).cloned().unwrap_or_else(|| def.category.clone()),
                "tier": def.tier,
                "status": def.status,
                "matched": hit.matched(),
                "spans": spans,
                "excluded": excluded,
            })
        })
        .collect();
    Ok((
        NO_STORE,
        Json(json!({
            "normalized": norm,
            "truncated": truncated,
            // What active rules alone decide; trial hits are only recorded.
            "outcome": outcome,
            "hits": hits,
        })),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CheckSamplesInput {
    rule: RuleDraft,
    /// The rule being edited; omitted for a new rule.
    #[serde(default)]
    rule_id: Option<i64>,
}

struct SampleText {
    id: String,
    source: &'static str,
    category: String,
    expect: Expect,
    text: Zeroizing<String>,
}

/// Decrypts the owner samples. Unreadable ones are skipped and counted.
fn owner_samples(
    runtime: &ModerationRuntime,
    conn: &Connection,
) -> Result<(Vec<(manage::SampleRow, Zeroizing<String>)>, usize), AppError> {
    let mut out = Vec::new();
    let mut unreadable = 0;
    for row in manage::list_samples(conn)? {
        let (ciphertext, nonce, version) = &row.sealed;
        match runtime
            .ring()
            .open(ciphertext, nonce, &sample_aad(&row.category), *version)
        {
            Ok(text) => out.push((row, text)),
            Err(error) => {
                tracing::warn!(sample_id = row.id, %error, "open request moderation sample failed");
                unreadable += 1;
            }
        }
    }
    Ok((out, unreadable))
}

/// Runs every sample (shipped and owner) through the live rules and through
/// the live rules with the draft applied, and reports what the draft
/// changes: new false blocks and new misses.
async fn check_samples(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(input): Json<CheckSamplesInput>,
) -> Result<impl IntoResponse, AppError> {
    admin(&state, &headers, peer).await?;
    let runtime = &state.request_moderation;
    let snap = runtime.snapshot();
    let (draft, owned) = {
        let conn = state.store.conn.lock().await;
        let id = input.rule_id.unwrap_or(-1);
        (
            compile_draft(&conn, &input.rule, id)?,
            owner_samples(runtime, &conn)?,
        )
    };
    let (owned, unreadable) = owned;
    let mut samples: Vec<SampleText> = BUILTIN_SAMPLES
        .iter()
        .map(|s| SampleText {
            id: s.id.clone(),
            source: "builtin",
            category: s.category.to_string(),
            expect: s.expect,
            text: Zeroizing::new(s.text.clone()),
        })
        .collect();
    samples.extend(owned.into_iter().map(|(row, text)| SampleText {
        id: format!("owner:{}", row.id),
        source: "owner",
        category: row.category,
        expect: row.expect,
        text,
    }));
    let draft_id = draft.id;
    let before_defs = defs_with(&snap, None);
    let after_defs = defs_with(&snap, Some(&draft));
    let report = tokio::task::spawn_blocking(move || {
        let before = RuleSet::compile(0, before_defs).0;
        let after = RuleSet::compile(0, after_defs).0;
        let mut changed = Vec::new();
        let mut draft_hits = 0usize;
        let mut wrong_after = 0usize;
        for sample in &samples {
            let (was, _) = local_outcome(&before, &sample.text, false);
            let (now, matched) = local_outcome(&after, &sample.text, false);
            if matched.iter().any(|&i| after.rules[i].def.id == draft_id) {
                draft_hits += 1;
            }
            if now != sample.expect {
                wrong_after += 1;
            }
            let kind = match (sample.expect, was, now) {
                (_, was, now) if was == now => continue,
                (Expect::Block, Expect::Block, _) => "newMiss",
                (Expect::Signal, Expect::Signal | Expect::Block, Expect::Allow) => "newMiss",
                (Expect::Allow | Expect::Signal, _, Expect::Block) => "newFalseBlock",
                (Expect::Allow, Expect::Allow, Expect::Signal) => "newFalseSignal",
                (expect, _, now) if now == expect => "fixed",
                _ => "changed",
            };
            changed.push(json!({
                "id": sample.id,
                "source": sample.source,
                "category": sample.category,
                "expect": sample.expect,
                "before": was,
                "after": now,
                "kind": kind,
                "text": sample.text.as_str(),
            }));
        }
        json!({
            "total": samples.len(),
            "draftHits": draft_hits,
            "wrongAfter": wrong_after,
            "changed": changed,
        })
    })
    .await
    .map_err(|error| AppError::Internal(format!("check moderation samples: {error}")))?;
    let mut report = report;
    report["unreadable"] = json!(unreadable);
    Ok((NO_STORE, Json(report)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReplayInput {
    /// The edited rule; omitted replays the stored rule.
    #[serde(default)]
    rule: Option<RuleDraft>,
}

/// Replays the stored evidence of the last 30 days' hits of a rule against
/// a draft of it: which past events would no longer match. Evidence is
/// only the redacted text around each hit, so this shows lost hits, not
/// new ones.
async fn replay_rule(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
    Json(input): Json<ReplayInput>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let runtime = &state.request_moderation;
    let (def, candidates) = {
        let conn = state.store.conn.lock().await;
        let def = match &input.rule {
            Some(draft) => compile_draft(&conn, draft, id)?,
            None => {
                let mut def = mstore::load_rule(&conn, id)?
                    .ok_or_else(|| AppError::NotFound("rule not found".into()))?
                    .def;
                def.status = RuleStatus::Active;
                def
            }
        };
        let candidates = events::replay_candidates(&conn, id, now_ms())?;
        admin.audit(
            &conn,
            "request_moderation.rule_replay",
            json!({ "ruleId": id, "events": candidates.len() }),
        )?;
        (def, candidates)
    };
    let mut texts = Vec::with_capacity(candidates.len());
    let mut unreadable = 0usize;
    for (event_id, request_id, created_ms, action, (ciphertext, nonce, version)) in candidates {
        match runtime
            .ring()
            .open(&ciphertext, &nonce, &evidence_aad(&request_id), version)
        {
            Ok(plain) => {
                let evidence: Evidence = serde_json::from_str(&plain).unwrap_or_default();
                let snippets: Vec<Zeroizing<String>> = evidence
                    .snippets
                    .into_iter()
                    .filter(|s| s.rule_id == id)
                    .map(|s| Zeroizing::new(s.text))
                    .collect();
                texts.push((event_id, request_id, created_ms, action, snippets));
            }
            Err(_) => unreadable += 1,
        }
    }
    let report = tokio::task::spawn_blocking(move || {
        let set = RuleSet::compile(0, vec![def]).0;
        let total = texts.len();
        let mut lost = Vec::new();
        let mut lost_count = 0usize;
        for (event_id, request_id, created_ms, action, snippets) in &texts {
            let still = snippets
                .iter()
                .any(|text| set.evaluate(&normalize(text)).iter().any(|h| h.matched()));
            if !still {
                lost_count += 1;
                if lost.len() < MAX_REPLAY_ITEMS {
                    lost.push(json!({
                        "eventId": event_id,
                        "requestId": request_id,
                        "createdMs": created_ms,
                        "action": action,
                    }));
                }
            }
        }
        json!({
            "total": total,
            "stillMatch": total - lost_count,
            "noLongerMatch": lost_count,
            "items": lost,
        })
    })
    .await
    .map_err(|error| AppError::Internal(format!("replay moderation rule: {error}")))?;
    let mut report = report;
    report["unreadable"] = json!(unreadable);
    Ok((NO_STORE, Json(report)))
}

// ------------------------------------------------------------------ samples

async fn list_samples(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let runtime = &state.request_moderation;
    let (owned, unreadable) = {
        let conn = state.store.conn.lock().await;
        let owned = owner_samples(runtime, &conn)?;
        admin.audit(
            &conn,
            "request_moderation.samples_view",
            json!({ "owner": owned.0.len() }),
        )?;
        owned
    };
    let owner: Vec<Value> = owned
        .into_iter()
        .map(|(row, text)| {
            json!({
                "id": row.id,
                "category": row.category,
                "expect": row.expect,
                "text": text.as_str(),
                "sourceEventId": row.source_event_id,
                "note": row.note,
                "createdBy": row.created_by,
                "createdMs": row.created_ms,
            })
        })
        .collect();
    let builtin: Vec<Value> = BUILTIN_SAMPLES
        .iter()
        .map(|s| {
            json!({
                "id": s.id,
                "category": s.category,
                "expect": s.expect,
                "text": s.text,
                "lang": s.lang,
                "note": s.note,
            })
        })
        .collect();
    Ok((
        NO_STORE,
        Json(json!({
            "owner": owner,
            "builtin": builtin,
            "unreadable": unreadable,
            "max": manage::MAX_SAMPLES,
        })),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SampleInput {
    category: String,
    expect: Expect,
    /// The sample text; or omit it and give `eventId` to copy that
    /// event's redacted evidence.
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    event_id: Option<i64>,
    #[serde(default)]
    note: String,
}

async fn create_sample(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(input): Json<SampleInput>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let runtime = &state.request_moderation;
    let note = input.note.trim().to_string();
    if note.chars().count() > manage::MAX_NOTE_CHARS {
        return Err(invalid(
            "request_moderation_sample_invalid",
            "note must be at most 500 characters",
            json!({ "field": "note" }),
        ));
    }
    let category = input.category.trim().to_string();
    if runtime.snapshot().category(&category).is_none() {
        return Err(invalid(
            "request_moderation_sample_invalid",
            "unknown category",
            json!({ "field": "category" }),
        ));
    }
    let conn = state.store.conn.lock().await;
    let text: Zeroizing<String> = match (&input.text, input.event_id) {
        (Some(text), _) => Zeroizing::new(text.trim().to_string()),
        (None, Some(event_id)) => {
            let (request_id, (ciphertext, nonce, version)) =
                events::sealed_evidence(&conn, event_id)?.ok_or_else(|| {
                    not_found(
                        "request_moderation_evidence_expired",
                        "evidence expired or was never stored",
                        json!({ "eventId": event_id }),
                    )
                })?;
            let plain =
                runtime
                    .ring()
                    .open(&ciphertext, &nonce, &evidence_aad(&request_id), version)?;
            let evidence: Evidence = serde_json::from_str(&plain).unwrap_or_default();
            Zeroizing::new(
                evidence
                    .snippets
                    .iter()
                    .map(|s| s.text.as_str())
                    .collect::<Vec<_>>()
                    .join("\n"),
            )
        }
        (None, None) => Zeroizing::new(String::new()),
    };
    if text.is_empty() || text.chars().count() > manage::MAX_SAMPLE_CHARS {
        return Err(invalid(
            "request_moderation_sample_invalid",
            "sample text must be 1-4000 characters",
            json!({ "field": "text", "max": manage::MAX_SAMPLE_CHARS }),
        ));
    }
    let (ciphertext, nonce) = runtime.ring().seal(&text, &sample_aad(&category))?;
    let sealed = (ciphertext, nonce, runtime.ring().version);
    let id = manage::insert_sample(
        &conn,
        &category,
        input.expect,
        &sealed,
        input.event_id,
        &note,
        admin.email(),
        now_ms(),
    )?;
    admin.audit(
        &conn,
        "request_moderation.sample_create",
        json!({
            "sampleId": id,
            "category": category,
            "expect": input.expect,
            "sourceEventId": input.event_id,
        }),
    )?;
    Ok((NO_STORE, Json(json!({ "id": id }))))
}

async fn delete_sample(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, AppError> {
    let admin = admin(&state, &headers, peer).await?;
    let conn = state.store.conn.lock().await;
    if !manage::delete_sample(&conn, id)? {
        return Err(AppError::NotFound("sample not found".into()));
    }
    admin.audit(
        &conn,
        "request_moderation.sample_delete",
        json!({ "sampleId": id }),
    )?;
    Ok((NO_STORE, Json(json!({ "deleted": id }))))
}

// ------------------------------------------------- Share and own-account views

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageQuery {
    cursor: Option<String>,
    limit: Option<usize>,
}

/// Blocks on one Share, for its manager: when, which category, which
/// (masked) account. No content and no rule details.
async fn share_events(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(share_id): Path<String>,
    Query(query): Query<PageQuery>,
) -> Result<impl IntoResponse, AppError> {
    let session = signed_in(&state, &headers).await?;
    let allowed = crate::share_value_quotas::session_manages_share(&state, &session, &share_id)
        .await?
        || state.dynamic.read().await.is_admin(&session.email);
    if !allowed {
        return Err(AppError::coded_forbidden(
            "SHARE_FORBIDDEN",
            "Share owner or Router owner required",
            json!({ "shareId": share_id }),
        ));
    }
    let page = {
        let conn = state.store.conn.lock().await;
        events::share_list(&conn, &share_id, query.cursor.as_deref(), query.limit)?
    };
    let names = category_names(&state.request_moderation.snapshot());
    let items: Vec<Value> = page
        .items
        .into_iter()
        .map(|e| {
            let name = names
                .get(&e.category)
                .cloned()
                .unwrap_or_else(|| e.category.clone());
            let mut v = serde_json::to_value(e).unwrap_or(Value::Null);
            v["categoryName"] = json!(name);
            v
        })
        .collect();
    Ok((
        NO_STORE,
        Json(json!({ "items": items, "nextCursor": page.next_cursor })),
    ))
}

async fn own_events(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(query): Query<PageQuery>,
) -> Result<impl IntoResponse, AppError> {
    let session = signed_in(&state, &headers).await?;
    let now = now_ms();
    let (page, violations) = {
        let conn = state.store.conn.lock().await;
        let page = events::own_list(
            &conn,
            &session.user_id,
            query.cursor.as_deref(),
            query.limit,
            now,
        )?;
        let violations =
            mstore::violations_30d(&conn, std::slice::from_ref(&session.user_id), now)?;
        (page, violations.get(&session.user_id).copied().unwrap_or(0))
    };
    let names = category_names(&state.request_moderation.snapshot());
    let items: Vec<Value> = page
        .items
        .into_iter()
        .map(|e| {
            let name = names
                .get(&e.category)
                .cloned()
                .unwrap_or_else(|| e.category.clone());
            let mut v = serde_json::to_value(e).unwrap_or(Value::Null);
            v["categoryName"] = json!(name);
            v
        })
        .collect();
    Ok((
        NO_STORE,
        Json(json!({
            "items": items,
            "nextCursor": page.next_cursor,
            "violations30d": violations,
        })),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AppealInput {
    #[serde(default)]
    note: String,
}

async fn appeal_event(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(input): Json<AppealInput>,
) -> Result<impl IntoResponse, AppError> {
    let session = signed_in(&state, &headers).await?;
    let note = trimmed_reason(&input.note)?;
    let event = {
        let conn = state.store.conn.lock().await;
        events::appeal(&conn, &session.user_id, id, &note, now_ms())?
    };
    Ok((NO_STORE, Json(event)))
}
