//! Owner endpoints for capture sessions (contract in plan §10.6). Every
//! response is `private, no-store`; every write records an admin audit row.
use super::CaptureFilter;
use super::store::{self, LABELS, LabelUpdate, NewCapture, VerdictFilter};
use crate::agent_detect::{AGENT_DETECT_RULESET, AgentKey};
use crate::market_wallet_policy::db_error;
use crate::{ServerState, db::TransactionBehavior, db::params, error::AppError};
use axum::{
    Json, Router,
    extract::{ConnectInfo, Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use chrono::Utc;
use serde::Deserialize;
use std::net::SocketAddr;

const NO_STORE: [(header::HeaderName, &str); 1] = [(header::CACHE_CONTROL, "private, no-store")];
const MAX_BATCH_LABELS: usize = 200;
const MAX_NOTE_CHARS: usize = 500;

pub fn router() -> Router<ServerState> {
    Router::new()
        .route(
            "/v1/admin/agent-detection/captures",
            get(list_captures).post(create_capture),
        )
        .route(
            "/v1/admin/agent-detection/captures/:id",
            axum::routing::delete(delete_capture),
        )
        .route(
            "/v1/admin/agent-detection/captures/:id/stop",
            post(stop_capture),
        )
        .route(
            "/v1/admin/agent-detection/captures/:id/signatures",
            get(list_signatures),
        )
        .route(
            "/v1/admin/agent-detection/captures/:id/signatures/:signature/label",
            put(label_signature),
        )
        .route(
            "/v1/admin/agent-detection/captures/:id/labels",
            post(label_signatures),
        )
        .route(
            "/v1/admin/agent-detection/captures/:id/reevaluate",
            post(reevaluate),
        )
        .route(
            "/v1/admin/agent-detection/captures/:id/fixtures",
            get(export_fixtures),
        )
}

fn invalid(field: &'static str, message: &str) -> AppError {
    AppError::coded_bad_request(
        "agent_capture_invalid",
        message.to_string(),
        serde_json::json!({ "field": field }),
    )
}

fn not_found(id: &str) -> AppError {
    AppError::Coded {
        status: StatusCode::NOT_FOUND,
        code: "agent_capture_not_found",
        message: "capture session not found".into(),
        details: serde_json::json!({ "captureId": id }),
    }
}

fn check_signature(signature: &str) -> Result<(), AppError> {
    if signature.len() == 64
        && signature
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        Ok(())
    } else {
        Err(invalid(
            "signature",
            "signature must be 64 lowercase hex characters",
        ))
    }
}

fn parse_label(raw: Option<&str>) -> Result<Option<&str>, AppError> {
    match raw {
        None => Ok(None),
        Some(label) if LABELS.contains(&label) => Ok(Some(label)),
        Some(_) => Err(invalid("label", "unknown label")),
    }
}

fn normalize_note(raw: Option<String>) -> Result<Option<String>, AppError> {
    let Some(note) = raw.map(|note| note.trim().to_string()) else {
        return Ok(None);
    };
    if note.is_empty() {
        return Ok(None);
    }
    if note.chars().count() > MAX_NOTE_CHARS {
        return Err(invalid("note", "note is limited to 500 characters"));
    }
    Ok(Some(note))
}

async fn refresh_runtime(state: &ServerState) {
    if let Err(error) = super::refresh(&state.store.conn, &state.store.agent_audit).await {
        tracing::warn!(error = %error, "agent capture refresh failed");
    }
}

async fn list_captures(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    crate::api::require_admin_session(&state, &headers).await?;
    let captures = {
        let conn = state.store.conn.lock().await;
        store::list_sessions(&conn)?
    };
    Ok((NO_STORE, Json(serde_json::json!({ "captures": captures }))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateCapture {
    scope: String,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    filter: Option<String>,
    #[serde(default)]
    duration_minutes: Option<i64>,
    #[serde(default)]
    sample_rate_percent: Option<i64>,
    #[serde(default)]
    max_signatures: Option<i64>,
    reason: String,
}

async fn create_capture(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(input): Json<CreateCapture>,
) -> Result<impl IntoResponse, AppError> {
    let actor = crate::api::require_admin_session(&state, &headers).await?;
    let filter = CaptureFilter::parse(input.filter.as_deref().unwrap_or("all"))
        .ok_or_else(|| invalid("filter", "unknown filter"))?;
    let duration_minutes = input.duration_minutes.unwrap_or(60);
    if !(15..=1440).contains(&duration_minutes) {
        return Err(invalid(
            "durationMinutes",
            "duration must be 15 to 1440 minutes",
        ));
    }
    let sample_rate_percent = input.sample_rate_percent.unwrap_or(100);
    if !(1..=100).contains(&sample_rate_percent) {
        return Err(invalid("sampleRatePercent", "sample rate must be 1 to 100"));
    }
    let max_signatures = input.max_signatures.unwrap_or(1000);
    if !(100..=5000).contains(&max_signatures) {
        return Err(invalid(
            "maxSignatures",
            "signature limit must be 100 to 5000",
        ));
    }
    let reason = input.reason.trim().to_string();
    if reason.is_empty() || reason.chars().count() > 200 {
        return Err(invalid("reason", "reason must be 1 to 200 characters"));
    }
    let scoped_email = match input.scope.as_str() {
        "all" => None,
        "user" => Some(
            input
                .email
                .as_deref()
                .map(|email| email.trim().to_ascii_lowercase())
                .filter(|email| !email.is_empty())
                .ok_or_else(|| invalid("email", "a user capture needs an email"))?,
        ),
        _ => return Err(invalid("scope", "scope must be all or user")),
    };
    let ip = crate::client_meta::extract_client_metadata(&headers, peer).ip;
    let now = Utc::now();
    let capture = {
        let conn = state.store.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin agent capture"))?;
        let scope_user_id = match &scoped_email {
            None => None,
            Some(email) => Some(
                tx.query_row(
                    "SELECT id FROM users WHERE email_normalized = ?1",
                    params![email],
                    |row| row.get::<_, String>(0),
                )
                .map_err(|error| match error {
                    crate::db::Error::QueryReturnedNoRows => AppError::coded_bad_request(
                        "agent_capture_user_not_found",
                        "no user has this email",
                        serde_json::json!({ "email": email }),
                    ),
                    other => db_error("find agent capture user")(other),
                })?,
            ),
        };
        let capture = store::create_session(
            &tx,
            &NewCapture {
                scope_user_id,
                filter,
                duration_minutes,
                sample_rate_percent,
                max_signatures,
                reason,
            },
            &actor.user_id,
            now,
        )?;
        crate::store::record_admin_audit_tx(
            &tx,
            Some(&actor.email),
            "agent_capture.start",
            Some(&serde_json::json!({
                "captureId": capture.id,
                "scope": capture.scope,
                "scopeEmail": capture.scope_email,
                "filter": capture.filter,
                "durationMinutes": duration_minutes,
                "sampleRatePercent": capture.sample_rate_percent,
                "maxSignatures": capture.max_signatures,
                "reason": capture.reason,
            })),
            ip.as_deref(),
        )?;
        tx.commit().map_err(db_error("commit agent capture"))?;
        capture
    };
    refresh_runtime(&state).await;
    Ok((
        StatusCode::CREATED,
        NO_STORE,
        Json(serde_json::json!({ "capture": capture })),
    ))
}

async fn stop_capture(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, AppError> {
    let actor = crate::api::require_admin_session(&state, &headers).await?;
    let ip = crate::client_meta::extract_client_metadata(&headers, peer).ip;
    let capture = {
        let conn = state.store.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin stop agent capture"))?;
        let was_running = store::session_view(&tx, &id)?
            .ok_or_else(|| not_found(&id))?
            .ended_at
            .is_none();
        let capture = store::stop_session(&tx, &id, Utc::now())?;
        if was_running {
            crate::store::record_admin_audit_tx(
                &tx,
                Some(&actor.email),
                "agent_capture.stop",
                Some(&serde_json::json!({
                    "captureId": capture.id,
                    "endReason": capture.end_reason,
                    "signatureCount": capture.signature_count,
                    "hitCount": capture.hit_count,
                })),
                ip.as_deref(),
            )?;
        }
        tx.commit().map_err(db_error("commit stop agent capture"))?;
        capture
    };
    refresh_runtime(&state).await;
    Ok((NO_STORE, Json(serde_json::json!({ "capture": capture }))))
}

async fn delete_capture(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let actor = crate::api::require_admin_session(&state, &headers).await?;
    let ip = crate::client_meta::extract_client_metadata(&headers, peer).ip;
    {
        let conn = state.store.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin delete agent capture"))?;
        let capture = store::delete_session(&tx, &id, Utc::now())?;
        crate::store::record_admin_audit_tx(
            &tx,
            Some(&actor.email),
            "agent_capture.delete",
            Some(&serde_json::json!({
                "captureId": capture.id,
                "createdAt": capture.created_at,
                "signatureCount": capture.signature_count,
            })),
            ip.as_deref(),
        )?;
        tx.commit()
            .map_err(db_error("commit delete agent capture"))?;
    }
    Ok((StatusCode::NO_CONTENT, NO_STORE).into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignatureQuery {
    #[serde(default)]
    verdict: Option<String>,
    #[serde(default)]
    agent: Option<String>,
    #[serde(default)]
    offset: Option<i64>,
    #[serde(default)]
    limit: Option<i64>,
}

async fn list_signatures(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<SignatureQuery>,
) -> Result<impl IntoResponse, AppError> {
    crate::api::require_admin_session(&state, &headers).await?;
    let verdict = VerdictFilter::parse(query.verdict.as_deref().unwrap_or("all"))
        .ok_or_else(|| invalid("verdict", "unknown verdict filter"))?;
    let agent = match query.agent.as_deref().filter(|agent| !agent.is_empty()) {
        None => None,
        Some(raw) => Some(AgentKey::parse(raw).ok_or_else(|| invalid("agent", "unknown Agent"))?),
    };
    let offset = query.offset.unwrap_or(0).max(0);
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let page = {
        let conn = state.store.conn.lock().await;
        store::session_view(&conn, &id)?.ok_or_else(|| not_found(&id))?;
        store::list_signatures(&conn, &id, verdict, agent, offset, limit)?
    };
    Ok((NO_STORE, Json(page)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LabelInput {
    label: Option<String>,
    #[serde(default)]
    note: Option<String>,
    expected_label_revision: i64,
}

async fn label_signature(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path((id, signature)): Path<(String, String)>,
    Json(input): Json<LabelInput>,
) -> Result<impl IntoResponse, AppError> {
    let actor = crate::api::require_admin_session(&state, &headers).await?;
    check_signature(&signature)?;
    let label = parse_label(input.label.as_deref())?;
    let note = normalize_note(input.note)?;
    let ip = crate::client_meta::extract_client_metadata(&headers, peer).ip;
    let view = {
        let conn = state.store.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin agent capture label"))?;
        store::session_view(&tx, &id)?.ok_or_else(|| not_found(&id))?;
        let before = store::signature_view(&tx, &id, &signature)?;
        store::set_labels(
            &tx,
            &id,
            &[LabelUpdate {
                signature: &signature,
                expected_label_revision: input.expected_label_revision,
            }],
            label,
            note.as_deref(),
            &actor.user_id,
            Utc::now(),
        )?;
        let view = store::signature_view(&tx, &id, &signature)?
            .ok_or_else(|| AppError::Internal("labelled signature vanished".into()))?;
        crate::store::record_admin_audit_tx(
            &tx,
            Some(&actor.email),
            "agent_capture.label",
            Some(&serde_json::json!({
                "captureId": id,
                "signatures": [signature],
                "before": before.and_then(|before| before.label),
                "label": label,
                "detectedAgent": view.detected_agent,
            })),
            ip.as_deref(),
        )?;
        tx.commit()
            .map_err(db_error("commit agent capture label"))?;
        view
    };
    Ok((NO_STORE, Json(serde_json::json!({ "signature": view }))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BatchItem {
    signature: String,
    expected_label_revision: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BatchLabelInput {
    signatures: Vec<BatchItem>,
    label: Option<String>,
    #[serde(default)]
    note: Option<String>,
}

async fn label_signatures(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
    Json(input): Json<BatchLabelInput>,
) -> Result<impl IntoResponse, AppError> {
    let actor = crate::api::require_admin_session(&state, &headers).await?;
    if input.signatures.is_empty() || input.signatures.len() > MAX_BATCH_LABELS {
        return Err(invalid("signatures", "label 1 to 200 signatures at a time"));
    }
    let mut seen = std::collections::HashSet::new();
    for item in &input.signatures {
        check_signature(&item.signature)?;
        if !seen.insert(item.signature.as_str()) {
            return Err(invalid("signatures", "a signature is listed twice"));
        }
    }
    let label = parse_label(input.label.as_deref())?;
    let note = normalize_note(input.note)?;
    let ip = crate::client_meta::extract_client_metadata(&headers, peer).ip;
    let updates = input
        .signatures
        .iter()
        .map(|item| LabelUpdate {
            signature: &item.signature,
            expected_label_revision: item.expected_label_revision,
        })
        .collect::<Vec<_>>();
    let updated = {
        let conn = state.store.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin agent capture labels"))?;
        store::session_view(&tx, &id)?.ok_or_else(|| not_found(&id))?;
        let updated = store::set_labels(
            &tx,
            &id,
            &updates,
            label,
            note.as_deref(),
            &actor.user_id,
            Utc::now(),
        )?;
        // One audit row per batch (plan §10.6).
        crate::store::record_admin_audit_tx(
            &tx,
            Some(&actor.email),
            "agent_capture.label",
            Some(&serde_json::json!({
                "captureId": id,
                "signatures": input.signatures.iter().map(|item| &item.signature).collect::<Vec<_>>(),
                "label": label,
            })),
            ip.as_deref(),
        )?;
        tx.commit()
            .map_err(db_error("commit agent capture labels"))?;
        updated
    };
    Ok((NO_STORE, Json(serde_json::json!({ "updated": updated }))))
}

async fn reevaluate(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, AppError> {
    let actor = crate::api::require_admin_session(&state, &headers).await?;
    let ip = crate::client_meta::extract_client_metadata(&headers, peer).ip;
    let (evaluated, changed) = {
        let conn = state.store.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin agent capture reevaluate"))?;
        store::session_view(&tx, &id)?.ok_or_else(|| not_found(&id))?;
        let result = store::reevaluate(&tx, &id)?;
        crate::store::record_admin_audit_tx(
            &tx,
            Some(&actor.email),
            "agent_capture.reevaluate",
            Some(&serde_json::json!({
                "captureId": id,
                "ruleset": AGENT_DETECT_RULESET,
                "evaluated": result.0,
                "changed": result.1,
            })),
            ip.as_deref(),
        )?;
        tx.commit()
            .map_err(db_error("commit agent capture reevaluate"))?;
        result
    };
    Ok((
        NO_STORE,
        Json(serde_json::json!({
            "ruleset": AGENT_DETECT_RULESET,
            "evaluated": evaluated,
            "changed": changed,
        })),
    ))
}

async fn export_fixtures(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let actor = crate::api::require_admin_session(&state, &headers).await?;
    let ip = crate::client_meta::extract_client_metadata(&headers, peer).ip;
    let fixtures = {
        let conn = state.store.conn.lock().await;
        store::session_view(&conn, &id)?.ok_or_else(|| not_found(&id))?;
        let fixtures = store::fixtures(&conn, &id)?;
        crate::store::record_admin_audit_tx(
            &conn,
            Some(&actor.email),
            "agent_capture.export",
            Some(&serde_json::json!({ "captureId": id, "cases": fixtures.len() })),
            ip.as_deref(),
        )?;
        fixtures
    };
    let short: String = id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(8)
        .collect();
    let disposition = format!("attachment; filename=\"agent-detect-capture-{short}.json\"");
    let mut response = (NO_STORE, Json(fixtures)).into_response();
    if let Ok(value) = header::HeaderValue::from_str(&disposition) {
        response
            .headers_mut()
            .insert(header::CONTENT_DISPOSITION, value);
    }
    Ok(response)
}
