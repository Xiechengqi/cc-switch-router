//! Wallet and marketplace notifications.
//!
//! * Buyer/Provider notices go through `market_notification_outbox`, written in
//!   the same transaction as the money event. A worker delivers them by email
//!   and, when the user has a ready Telegram binding, by Telegram. The same
//!   rows back an in-app feed.
//! * Owner alerts reuse `operator_alert_signal_outbox`, which the alerting
//!   service already delivers to the configured admin Telegram/Bark channels.
//!
//! Payloads never contain secrets, full payout addresses or checkout tokens.

use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::watch;
use uuid::Uuid;

use crate::ServerState;
use crate::db::{Connection, OptionalExtension, TransactionBehavior, params};
use crate::error::AppError;

const CLAIM_SECS: i64 = 120;
const MAX_ATTEMPTS: i64 = 8;
const BATCH: i64 = 25;
pub(crate) const RESEND_WEBHOOK_PATH: &str = "/v1/webhooks/resend";

pub(crate) fn allow_resend_webhook_ip(ip: std::net::IpAddr) -> bool {
    tracking::allow_webhook_ip(ip)
}

mod delivery;
#[cfg(test)]
mod delivery_tests;
mod diagnostics;
mod email;
mod policy;
mod safety;
#[cfg(test)]
mod safety_tests;
mod tracking;
use policy::notice_current_tx;

fn db_error(context: &'static str) -> impl FnOnce(crate::db::Error) -> AppError {
    move |error| AppError::Internal(format!("{context} failed: {error}"))
}

/// Every notification kind with its audience default and whether a user may
/// opt out. Security and contract-state notices are mandatory.
pub(crate) struct NotificationKind {
    pub kind: &'static str,
    pub mandatory: bool,
    pub subject_en: &'static str,
    pub subject_zh: &'static str,
}

pub(crate) const KINDS: &[NotificationKind] = &[
    NotificationKind {
        kind: "voucher_order_updated",
        mandatory: true,
        subject_en: "Voucher order updated",
        subject_zh: "卡密订单已更新",
    },
    NotificationKind {
        kind: "voucher_card_redeemed",
        mandatory: true,
        subject_en: "Voucher redeemed by another account",
        subject_zh: "卡密已被他人兑换",
    },
    NotificationKind {
        kind: "voucher_seller_changed",
        mandatory: true,
        subject_en: "Voucher selling status updated",
        subject_zh: "卡密出售状态已更新",
    },
    NotificationKind {
        kind: "wallet_transfer_return_requested",
        mandatory: true,
        subject_en: "Balance return requested",
        subject_zh: "余额退回申请待确认",
    },
    NotificationKind {
        kind: "wallet_transfer_return_resolved",
        mandatory: true,
        subject_en: "Balance return resolved",
        subject_zh: "余额退回申请已处理",
    },
    NotificationKind {
        kind: "wallet_passkey_registered",
        mandatory: true,
        subject_en: "Wallet Passkey registered",
        subject_zh: "钱包 Passkey 已登记",
    },
    NotificationKind {
        kind: "wallet_passkey_recovery",
        mandatory: true,
        subject_en: "Wallet security recovery",
        subject_zh: "钱包安全凭据已恢复",
    },
    NotificationKind {
        kind: "share_termination_updated",
        mandatory: true,
        subject_en: "Share rental termination updated",
        subject_zh: "Share 退租进度更新",
    },
    NotificationKind {
        kind: "client_termination_claim",
        mandatory: true,
        subject_en: "Client termination compensation claim",
        subject_zh: "Client 退租补偿申诉",
    },
    NotificationKind {
        kind: "client_termination_settled",
        mandatory: true,
        subject_en: "Client rental termination settlement",
        subject_zh: "Client 退租结算",
    },
    NotificationKind {
        kind: "earnings_converted",
        mandatory: true,
        subject_en: "Earnings moved to your wallet",
        subject_zh: "收益已转入平台余额",
    },
    NotificationKind {
        kind: "commission_policy_changed",
        mandatory: true,
        subject_en: "Provider service fee updated",
        subject_zh: "Provider 平台服务费已更新",
    },
    NotificationKind {
        kind: "wallet_transfer_sent",
        mandatory: true,
        subject_en: "Balance sent",
        subject_zh: "余额已转出",
    },
    NotificationKind {
        kind: "wallet_transfer_received",
        mandatory: true,
        subject_en: "Balance received",
        subject_zh: "余额已转入",
    },
    NotificationKind {
        kind: "wallet_transfer_pending",
        mandatory: true,
        subject_en: "Transfer scheduled",
        subject_zh: "转账已提交，等待到账",
    },
    NotificationKind {
        kind: "wallet_transfer_cancelled",
        mandatory: true,
        subject_en: "Transfer withdrawn",
        subject_zh: "转账已撤回",
    },
    NotificationKind {
        kind: "topup_credited",
        mandatory: true,
        subject_en: "Top-up credited",
        subject_zh: "充值已到账",
    },
    NotificationKind {
        kind: "topup_closed_unpaid",
        mandatory: false,
        subject_en: "Top-up closed without payment",
        subject_zh: "充值已关闭（未付款）",
    },
    NotificationKind {
        kind: "topup_review_required",
        mandatory: true,
        subject_en: "Top-up needs review",
        subject_zh: "充值需要人工核对",
    },
    NotificationKind {
        kind: "topup_reversed",
        mandatory: true,
        subject_en: "Top-up reversed",
        subject_zh: "充值已冲正",
    },
    NotificationKind {
        kind: "wallet_low_runway",
        mandatory: false,
        subject_en: "Wallet balance is running low",
        subject_zh: "钱包余额即将不足",
    },
    NotificationKind {
        kind: "renewal_upcoming_shortfall",
        mandatory: false,
        subject_en: "Upcoming renewal needs funds",
        subject_zh: "即将续费但余额不足",
    },
    NotificationKind {
        kind: "contract_suspended",
        mandatory: true,
        subject_en: "Service suspended",
        subject_zh: "服务已暂停",
    },
    NotificationKind {
        kind: "service_status_summary",
        mandatory: true,
        subject_en: "Service status summary",
        subject_zh: "服务状态汇总",
    },
    NotificationKind {
        kind: "contract_resumed",
        mandatory: true,
        subject_en: "Service resumed",
        subject_zh: "服务已恢复",
    },
    NotificationKind {
        kind: "contract_terminating_soon",
        mandatory: true,
        subject_en: "Suspended service will end soon",
        subject_zh: "暂停的服务即将终止",
    },
    NotificationKind {
        kind: "contract_terminated",
        mandatory: true,
        subject_en: "Service ended",
        subject_zh: "服务已终止",
    },
    NotificationKind {
        kind: "dispute_resolved",
        mandatory: true,
        subject_en: "Service dispute resolved",
        subject_zh: "服务争议已处理",
    },
    NotificationKind {
        kind: "earnings_held",
        mandatory: true,
        subject_en: "Earnings placed on hold",
        subject_zh: "收入已冻结",
    },
    NotificationKind {
        kind: "earnings_released",
        mandatory: true,
        subject_en: "Earnings released",
        subject_zh: "收入已解冻",
    },
];

pub(crate) fn kind(kind: &str) -> Option<&'static NotificationKind> {
    KINDS.iter().find(|entry| entry.kind == kind)
}

/// Queue a buyer or Provider notice. `dedupe_key` makes the call idempotent
/// across retries of the surrounding money operation.
#[allow(clippy::too_many_arguments)]
pub(crate) fn enqueue_user_notification_tx(
    conn: &Connection,
    audience: &str,
    recipient_user_id: &str,
    event_kind: &str,
    object_kind: &str,
    object_id: &str,
    dedupe_key: &str,
    payload: Value,
    time: &str,
) -> Result<(), AppError> {
    let Some(entry) = kind(event_kind) else {
        return Err(AppError::Internal(format!(
            "unknown market notification kind {event_kind}"
        )));
    };
    if !matches!(audience, "buyer" | "provider") || recipient_user_id.is_empty() {
        return Err(AppError::Internal(
            "invalid market notification recipient".into(),
        ));
    }
    conn.execute(
        "INSERT OR IGNORE INTO market_notification_outbox
         (id, audience, recipient_user_id, event_kind, object_kind, object_id, dedupe_key,
          payload_json, mandatory, status, next_attempt_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'queued', ?10, ?10)",
        params![
            Uuid::new_v4().to_string(),
            audience,
            recipient_user_id,
            event_kind,
            object_kind,
            object_id,
            dedupe_key,
            payload.to_string(),
            entry.mandatory,
            time
        ],
    )
    .map_err(db_error("enqueue market notification"))?;
    Ok(())
}

struct OwnerSignal {
    severity: &'static str,
    title: &'static str,
}

/// Severity and wording come from the notification kind registry; an
/// unregistered market kind fails closed to a record-only (never paged)
/// signal, so a new producer must register its wording explicitly.
fn owner_signal(kind: &str) -> OwnerSignal {
    let registered = crate::notification_kinds::describe(&format!("market_{kind}"));
    OwnerSignal {
        severity: crate::notification_kinds::severity_for_level(
            registered
                .map(|entry| entry.level)
                .unwrap_or(crate::notification_kinds::NoticeLevel::Record),
        ),
        title: registered
            .map(|entry| entry.copy.title_en)
            .unwrap_or("Marketplace finance notice"),
    }
}

/// Raise (or, with `resolved`, clear) an Owner alert through the operator
/// alert outbox. The fingerprint groups repeats of the same condition.
#[allow(clippy::too_many_arguments)]
pub(crate) fn owner_signal_tx(
    conn: &Connection,
    kind: &str,
    entity_kind: &str,
    entity_id: &str,
    details: Value,
    time: &str,
    resolved: bool,
) -> Result<(), AppError> {
    let signal = owner_signal(kind);
    let occurred_at = DateTime::parse_from_rfc3339(time)
        .map(|value| value.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now());
    let fingerprint = format!("market:{kind}:{entity_kind}:{entity_id}");
    let message = match details.get("summary").and_then(Value::as_str) {
        Some(summary) => summary.to_string(),
        None => format!("{} ({entity_kind} {entity_id})", signal.title),
    };
    crate::store::enqueue_operator_alert_signal_tx(
        conn,
        &Uuid::new_v4().to_string(),
        &fingerprint,
        if resolved { "resolved" } else { "firing" },
        &format!("market_{kind}"),
        entity_kind,
        Some(entity_id),
        signal.severity,
        signal.title,
        &message,
        details,
        occurred_at,
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NotificationView {
    id: String,
    audience: String,
    event_kind: String,
    object_kind: String,
    object_id: String,
    payload: Value,
    mandatory: bool,
    read_at: Option<String>,
    created_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FeedQuery {
    cursor: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FeedPage {
    items: Vec<NotificationView>,
    next_cursor: Option<String>,
    unread: i64,
}

fn feed_tx(conn: &Connection, user_id: &str, cursor: Option<&str>) -> Result<FeedPage, AppError> {
    let cursor_at = cursor
        .map(|id| {
            conn.query_row(
                "SELECT created_at FROM market_notification_outbox
                 WHERE id = ?1 AND recipient_user_id = ?2",
                params![id, user_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(db_error("read notification cursor"))?
            .ok_or_else(|| AppError::BadRequest("invalid notification cursor".into()))
        })
        .transpose()?;
    let mut statement = conn
        .prepare(
            "SELECT id, audience, event_kind, object_kind, object_id, payload_json, mandatory,
                    read_at, created_at
             FROM market_notification_outbox WHERE recipient_user_id = ?1
               AND (?2 IS NULL OR created_at < ?2 OR (created_at = ?2 AND id < ?3))
             ORDER BY created_at DESC, id DESC LIMIT 51",
        )
        .map_err(db_error("prepare notification feed"))?;
    let mut items = statement
        .query_map(params![user_id, cursor_at, cursor], |row| {
            let payload: String = row.get(5)?;
            Ok(NotificationView {
                id: row.get(0)?,
                audience: row.get(1)?,
                event_kind: row.get(2)?,
                object_kind: row.get(3)?,
                object_id: row.get(4)?,
                payload: serde_json::from_str(&payload).unwrap_or_else(|_| json!({})),
                mandatory: row.get::<_, i64>(6)? == 1,
                read_at: row.get(7)?,
                created_at: row.get(8)?,
            })
        })
        .map_err(db_error("query notification feed"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error("read notification feed"))?;
    let has_more = items.len() > 50;
    items.truncate(50);
    let next_cursor = has_more
        .then(|| items.last().map(|item| item.id.clone()))
        .flatten();
    let unread: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM market_notification_outbox
             WHERE recipient_user_id = ?1 AND read_at IS NULL",
            params![user_id],
            |row| row.get(0),
        )
        .map_err(db_error("count unread notifications"))?;
    Ok(FeedPage {
        items,
        next_cursor,
        unread,
    })
}

async fn list_feed(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(query): Query<FeedQuery>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = require_session(&state, &headers).await?;
    let conn = state.store.conn.lock().await;
    Ok((
        no_store(),
        Json(feed_tx(&conn, &session.user_id, query.cursor.as_deref())?),
    ))
}

async fn mark_read(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = require_session(&state, &headers).await?;
    let conn = state.store.conn.lock().await;
    let time = Utc::now().to_rfc3339();
    if id == "all" {
        conn.execute(
            "UPDATE market_notification_outbox SET read_at = ?2
             WHERE recipient_user_id = ?1 AND read_at IS NULL",
            params![session.user_id, time],
        )
        .map_err(db_error("mark notifications read"))?;
    } else {
        conn.execute(
            "UPDATE market_notification_outbox SET read_at = COALESCE(read_at, ?3)
             WHERE id = ?1 AND recipient_user_id = ?2",
            params![id, session.user_id, time],
        )
        .map_err(db_error("mark notification read"))?;
    }
    Ok((no_store(), Json(json!({ "ok": true }))))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PreferenceView {
    event_kind: &'static str,
    mandatory: bool,
    enabled: bool,
}

fn preferences_tx(conn: &Connection, user_id: &str) -> Result<Vec<PreferenceView>, AppError> {
    KINDS
        .iter()
        .filter(|entry| !matches!(entry.kind, "topup_closed_unpaid" | "earnings_converted"))
        .map(|entry| {
            let enabled = if entry.mandatory {
                true
            } else {
                conn.query_row(
                    "SELECT enabled FROM market_notification_preferences
                     WHERE user_id = ?1 AND event_kind = ?2",
                    params![user_id, entry.kind],
                    |row| row.get::<_, i64>(0),
                )
                .optional()
                .map_err(db_error("read notification preference"))?
                .is_none_or(|value| value == 1)
            };
            Ok(PreferenceView {
                event_kind: entry.kind,
                mandatory: entry.mandatory,
                enabled,
            })
        })
        .collect()
}

async fn get_preferences(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = require_session(&state, &headers).await?;
    let conn = state.store.conn.lock().await;
    Ok((no_store(), Json(preferences_tx(&conn, &session.user_id)?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PreferenceUpdate {
    event_kind: String,
    enabled: bool,
}

async fn put_preferences(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(input): Json<Vec<PreferenceUpdate>>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = require_session(&state, &headers).await?;
    if input.len() > KINDS.len() {
        return Err(AppError::BadRequest("too many preference updates".into()));
    }
    let conn = state.store.conn.lock().await;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error("begin notification preferences"))?;
    let time = Utc::now().to_rfc3339();
    for update in &input {
        let entry = kind(&update.event_kind)
            .ok_or_else(|| AppError::BadRequest("unknown notification kind".into()))?;
        if entry.mandatory && !update.enabled {
            return Err(AppError::BadRequest(
                "security and service-state notices cannot be disabled".into(),
            ));
        }
        tx.execute(
            "INSERT INTO market_notification_preferences (user_id, event_kind, enabled, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(user_id, event_kind) DO UPDATE SET enabled = excluded.enabled,
                 updated_at = excluded.updated_at",
            params![session.user_id, entry.kind, update.enabled, time],
        )
        .map_err(db_error("save notification preference"))?;
    }
    let view = preferences_tx(&tx, &session.user_id)?;
    tx.commit()
        .map_err(db_error("commit notification preferences"))?;
    Ok((no_store(), Json(view)))
}

async fn require_session(
    state: &ServerState,
    headers: &HeaderMap,
) -> Result<crate::models::AuthSession, AppError> {
    crate::api::resolve_router_session(state, headers)
        .await?
        .ok_or_else(|| AppError::Unauthorized("login required".into()))
}

fn no_store() -> [(axum::http::header::HeaderName, &'static str); 1] {
    [(axum::http::header::CACHE_CONTROL, "private, no-store")]
}

pub fn router() -> Router<ServerState> {
    Router::new()
        .merge(tracking::router())
        .merge(diagnostics::router())
        .route("/v1/market-notifications", get(list_feed))
        .route("/v1/market-notifications/:id/read", post(mark_read))
        .route(
            "/v1/market-notifications/preferences",
            get(get_preferences).put(put_preferences),
        )
}

struct Claimed {
    id: String,
    recipient_user_id: String,
    event_kind: String,
    payload: Value,
    mandatory: bool,
    attempts: i64,
}

fn claim_tx(conn: &Connection, worker: &str, now: &str) -> Result<Vec<Claimed>, AppError> {
    let at = DateTime::parse_from_rfc3339(now)
        .map_err(|_| AppError::Internal("invalid notification claim time".into()))?;
    let expires = (at + chrono::Duration::seconds(CLAIM_SECS)).to_rfc3339();
    let ids = {
        let mut statement = conn
            .prepare(
                "SELECT id FROM market_notification_outbox
                 WHERE (status = 'queued' AND next_attempt_at <= ?1)
                    OR (status = 'claimed' AND claim_expires_at <= ?1)
                 ORDER BY CASE WHEN event_kind IN ('contract_suspended','contract_resumed',
                    'contract_terminating_soon','contract_terminated','wallet_low_runway',
                    'renewal_upcoming_shortfall','service_status_summary') THEN 1 ELSE 0 END,
                    next_attempt_at, id LIMIT ?2",
            )
            .map_err(db_error("prepare notification claim"))?;
        statement
            .query_map(params![now, 1], |row| row.get::<_, String>(0))
            .map_err(db_error("query notification claim"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read notification claim"))?
    };
    let mut claimed = Vec::new();
    for id in ids {
        let changed = conn
            .execute(
                "UPDATE market_notification_outbox
                 SET status = 'claimed', claimed_by = ?2, claim_expires_at = ?3,
                     attempts = attempts + 1
                 WHERE id = ?1 AND ((status = 'queued' AND next_attempt_at <= ?4)
                    OR (status = 'claimed' AND claim_expires_at <= ?4))",
                params![id, worker, expires, now],
            )
            .map_err(db_error("claim notification"))?;
        if changed != 1 {
            continue;
        }
        let row = conn
            .query_row(
                "SELECT recipient_user_id, event_kind, payload_json, mandatory, attempts, dedupe_key, created_at, object_id
                 FROM market_notification_outbox WHERE id = ?1",
                params![id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, i64>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, String>(6)?,
                        row.get::<_, String>(7)?,
                    ))
                },
            )
            .map_err(db_error("read claimed notification"))?;
        let mut payload: Value = serde_json::from_str(&row.2).unwrap_or_else(|_| json!({}));
        payload["notificationEventKey"] = json!(row.5);
        payload["notificationTime"] = json!(row.6);
        payload["notificationObjectId"] = json!(row.7);
        claimed.push(Claimed {
            id,
            recipient_user_id: row.0,
            event_kind: row.1,
            payload,
            mandatory: row.3 == 1,
            attempts: row.4,
        });
    }
    Ok(claimed)
}

struct Recipient {
    email: Option<String>,
    telegram_chat: Option<String>,
    opted_out: bool,
}

fn recipient_tx(conn: &Connection, item: &Claimed) -> Result<Recipient, AppError> {
    let email: Option<String> = conn
        .query_row(
            "SELECT email_normalized FROM users WHERE id = ?1 AND status='active' AND email_verified_at IS NOT NULL",
            params![item.recipient_user_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error("read notification recipient"))?
        .flatten();
    let telegram_chat: Option<String> = conn
        .query_row(
            "SELECT target FROM user_notification_channels
             WHERE user_id = ?1 AND channel = 'telegram' AND enabled = 1 AND state = 'ready'
             AND EXISTS(SELECT 1 FROM users WHERE id=?1 AND status='active' AND email_verified_at IS NOT NULL)",
            params![item.recipient_user_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error("read notification telegram binding"))?
        .flatten();
    let opted_out = !kind(&item.event_kind).is_some_and(|kind| kind.mandatory)
        && conn
            .query_row(
                "SELECT enabled FROM market_notification_preferences
                 WHERE user_id = ?1 AND event_kind = ?2",
                params![item.recipient_user_id, item.event_kind],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(db_error("read notification preference"))?
            .is_some_and(|enabled| enabled == 0);
    Ok(Recipient {
        email,
        telegram_chat,
        opted_out,
    })
}

fn amount_text(payload: &Value) -> Option<String> {
    email::amount(payload)
}

/// Short bilingual text. It names the state change and the amount; detail
/// stays behind the authenticated wallet page link.
fn render(item: &Claimed, dashboard: &str) -> (String, String) {
    let entry = kind(&item.event_kind);
    let subject_en = entry.map_or("Wallet update", |entry| entry.subject_en);
    let subject_zh = entry.map_or("钱包通知", |entry| entry.subject_zh);
    let amount = amount_text(&item.payload);
    let status = item
        .payload
        .get("status")
        .and_then(Value::as_str)
        .map(|status| format!(" · {status}"))
        .unwrap_or_default();
    let mut detail = match &amount {
        Some(amount) => format!("{amount}{status}"),
        None => status.trim_start_matches(" · ").to_string(),
    };
    if item.event_kind == "commission_policy_changed" {
        let rate = item
            .payload
            .get("rateBps")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let effective = item
            .payload
            .get("effectiveAt")
            .and_then(Value::as_str)
            .unwrap_or("—");
        let subject = format!("{subject_zh} / {subject_en}");
        let body = format!(
            "{subject_zh}：{}.{:02}%；生效时间：{effective}。仅适用于新的计费周期，已承诺周期不变；收益自动到账不再扣费。\n{subject_en}: {}.{:02}%. Effective: {effective}. Applies to new service periods only; committed periods stay unchanged. Automatic income credit has no additional service fee.\n\n{}/account/provider-settings/?tab=income",
            rate / 100,
            rate % 100,
            rate / 100,
            rate % 100,
            dashboard.trim_end_matches('/')
        );
        return (subject, body);
    }
    if item.event_kind == "voucher_seller_changed" {
        let suspended = item.payload.get("suspended").and_then(Value::as_bool) != Some(false);
        let (zh, en) = if suspended {
            (
                "你的卡密出售权限已被平台暂停，挂售已从市场隐藏，不能新建挂售。进行中的订单仍需按订单页处理。",
                "Your voucher selling access is suspended. Your listings are hidden and new listings are blocked. Open orders still need handling on the order page.",
            )
        } else {
            (
                "你的卡密出售权限已恢复，可以重新挂售。",
                "Your voucher selling access is restored. You can list vouchers again.",
            )
        };
        return (
            format!("{subject_zh} / {subject_en}"),
            format!(
                "{zh}\n{en}\n\n{}/vouchers/?view=selling",
                dashboard.trim_end_matches('/')
            ),
        );
    }
    if item.event_kind == "voucher_order_updated" {
        let url = email::destination(item, dashboard).unwrap_or_else(|| dashboard.to_string());
        return (
            format!("{subject_zh} / {subject_en}"),
            format!("{subject_zh} / {subject_en}\n{url}"),
        );
    }
    if item.event_kind == "contract_terminated"
        && item.payload.get("reason").and_then(Value::as_str) == Some("trial_completed")
    {
        return (
            "试用已结束 / Trial ended".into(),
            format!(
                "仅试用的 Share 车位已随试用结束自动退租，未扣费。\nYour trial-only Share rental ended with its trial. Nothing was charged.\n\n{}/share-market/",
                dashboard.trim_end_matches('/')
            ),
        );
    }
    if item.event_kind == "earnings_converted" {
        let id = item
            .payload
            .get("conversionId")
            .and_then(Value::as_str)
            .unwrap_or("—");
        let amount = amount.as_deref().unwrap_or("—");
        return (
            format!("{subject_zh} / {subject_en}"),
            format!(
                "{subject_zh}：{amount}。可消费或转出，不可提现或转回收益。转换编号：{id}。\n\
             {subject_en}: {amount}. Available for services or sending to other users, not withdrawal or conversion back to earnings. Reference: {id}.\n\n{}/account/wallet/",
                dashboard.trim_end_matches('/')
            ),
        );
    }
    if matches!(
        item.event_kind.as_str(),
        "wallet_transfer_sent"
            | "wallet_transfer_received"
            | "wallet_transfer_pending"
            | "wallet_transfer_cancelled"
    ) {
        let counterparty = item
            .payload
            .get(if item.event_kind == "wallet_transfer_received" {
                "senderEmail"
            } else {
                "recipientEmail"
            })
            .and_then(Value::as_str)
            .unwrap_or("");
        detail.push_str(&format!(" · {counterparty}"));
    }
    let subject = format!("{subject_zh} / {subject_en}");
    let body = format!(
        "{subject_zh}{}\n{subject_en}{}\n\n{dashboard}/account/wallet/",
        if detail.is_empty() {
            String::new()
        } else {
            format!("：{detail}")
        },
        if detail.is_empty() {
            String::new()
        } else {
            format!(": {detail}")
        },
    );
    (subject, body)
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn render_email(item: &Claimed, dashboard: &str) -> (String, String, String) {
    email::render(item, dashboard)
}

fn voucher_seller_notice_current_tx(conn: &Connection, item: &Claimed) -> Result<bool, AppError> {
    let suspended = item.payload.get("suspended").and_then(Value::as_bool) != Some(false);
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM market_voucher_seller_suspensions WHERE user_id=?1 AND suspended=?2)",
        params![item.recipient_user_id, suspended],
        |r| r.get(0),
    )
    .map_err(db_error("recheck voucher seller notice"))
}

fn finish_tx(
    conn: &Connection,
    item: &Claimed,
    result: &Result<String, crate::notifications::DeliveryFailure>,
    now: &str,
) -> Result<(), AppError> {
    match result {
        Ok(channels) => {
            // A receipt may have succeeded before a sibling was retried and
            // superseded. Keep that historical delivery visible in the total.
            let mut outcomes = channels.split(',').map(str::to_string).collect::<Vec<_>>();
            let mut statement = conn
                .prepare(
                    "SELECT channel,status FROM market_notification_deliveries
                 WHERE event_id=?1 AND status IN ('sent','failed','uncertain')",
                )
                .map_err(db_error("prepare completed notification channels"))?;
            let rows = statement
                .query_map(params![item.id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(db_error("read completed notification channels"))?;
            for row in rows {
                let (channel, status) =
                    row.map_err(db_error("read notification channel status"))?;
                if !outcomes
                    .iter()
                    .any(|outcome| outcome.starts_with(&format!("{channel}:")))
                {
                    outcomes.push(format!("{channel}:{status}"));
                }
            }
            let channels = outcomes.join(",");
            let sent = channels
                .split(',')
                .any(|channel| channel.ends_with(":sent"));
            let failed = channels
                .split(',')
                .any(|channel| channel.ends_with(":failed") || channel.ends_with(":uncertain"));
            let status = if sent {
                "sent"
            } else if failed {
                "failed"
            } else {
                "suppressed"
            };
            conn.execute(
                "UPDATE market_notification_outbox
                 SET status = ?5, delivered_channels = ?2,
                     sent_at = CASE WHEN ?5='sent' THEN ?3 ELSE NULL END, claimed_by = NULL,
                     claim_expires_at = NULL, last_error = NULL
                 WHERE id = ?1 AND status='claimed' AND attempts=?4",
                params![item.id, channels, now, item.attempts, status],
            )
        }
        Err(error) => {
            let at = DateTime::parse_from_rfc3339(now)
                .map_err(|_| AppError::Internal("invalid notification finish time".into()))?
                .with_timezone(&Utc);
            let delay = 60_i64 * 2_i64.pow(item.attempts.clamp(0, 8) as u32);
            let next = error
                .retry_at
                .unwrap_or(at + chrono::Duration::seconds(delay.min(21_600)))
                .max(at + chrono::Duration::seconds(1))
                .to_rfc3339();
            // Channel tasks own their bounded retry counts. Do not exhaust the
            // aggregate event while a sibling task is leased or rate-limited.
            conn.execute(
                "UPDATE market_notification_outbox
                 SET status = CASE WHEN ?4=0 THEN 'failed' ELSE 'queued' END,
                     next_attempt_at = ?3, last_error = ?2, claimed_by = NULL,
                     claim_expires_at = NULL
                 WHERE id = ?1 AND status='claimed' AND attempts=?5",
                params![
                    item.id,
                    crate::notifications::sanitize_delivery_error(&error.message),
                    next,
                    error.retryable,
                    item.attempts
                ],
            )
        }
    }
    .map_err(db_error("finish market notification"))?;
    Ok(())
}

pub async fn run_service(
    state: ServerState,
    mut shutdown: watch::Receiver<bool>,
) -> anyhow::Result<()> {
    let http = reqwest::Client::builder()
        .user_agent("tokenswitch-router/0.1 market-notifications")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .build()?;
    let worker = format!("market-notify-{}", Uuid::new_v4());
    let mut interval = tokio::time::interval(Duration::from_secs(10));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut reminders = tokio::time::interval(Duration::from_secs(3_600));
    reminders.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut digests = tokio::time::interval(Duration::from_secs(60));
    digests.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _ = digests.tick() => {
                let conn = state.store.conn.lock().await;
                let result = conn.transaction_with_behavior(TransactionBehavior::Immediate)
                    .map_err(db_error("begin service digest queue"))
                    .and_then(|tx| {
                        safety::queue_digests_tx(&tx, &Utc::now().to_rfc3339(), &state.config.service_notice_limits)?;
                        tx.commit().map_err(db_error("commit service digests"))
                    });
                if result.is_err() { tracing::warn!("service digest queue deferred"); }
            }
            _ = reminders.tick() => {
                let conn = state.store.conn.lock().await;
                let result = conn
                    .transaction_with_behavior(TransactionBehavior::Immediate)
                    .map_err(db_error("begin funding reminders"))
                    .and_then(|tx| {
                        let queued = crate::market_platform_contracts::queue_funding_reminders_tx(&tx, Utc::now())?;
                        tx.commit().map_err(db_error("commit funding reminders"))?;
                        Ok(queued)
                    });
                if result.is_err() {
                    tracing::warn!("market funding reminders deferred");
                }
            }
            _ = interval.tick() => {
                // Claim immediately before I/O. A batch of 25 serial deliveries
                // used to outlive the lease of the later events in the batch.
                for _ in 0..BATCH {
                    if *shutdown.borrow() { break; }
                    let now = Utc::now().to_rfc3339();
                    let claimed = {
                        let conn = state.store.conn.lock().await;
                        claim_tx(&conn, &worker, &now)
                    };
                    let item = match claimed {
                        Ok(mut claimed) if !claimed.is_empty() => claimed.remove(0),
                        Ok(_) => break,
                        Err(_) => {
                            tracing::warn!("market notification queue unavailable");
                            break;
                        }
                    };
                    let result = delivery::deliver(&state, &http, &item).await;
                    let conn = state.store.conn.lock().await;
                    if finish_tx(&conn, &item, &result, &Utc::now().to_rfc3339()).is_err() {
                        tracing::warn!("market notification result could not be recorded");
                    }
                }
            }
            changed = shutdown.changed() => {
                if changed.is_err() || *shutdown.borrow() { break; }
            }
        }
    }
    Ok(())
}

pub async fn run_tracking_service(
    state: ServerState,
    shutdown: watch::Receiver<bool>,
) -> anyhow::Result<()> {
    tracking::run_service(state, shutdown).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory() -> Connection {
        crate::test_support::database().expect("copy notification schema")
    }

    #[test]
    fn voucher_seller_notices_follow_the_current_suspension() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE market_voucher_seller_suspensions(user_id TEXT,suspended INTEGER);
            INSERT INTO market_voucher_seller_suspensions VALUES('seller',1);",
        )
        .unwrap();
        let mut item = Claimed {
            id: "notice".into(),
            recipient_user_id: "seller".into(),
            event_kind: "voucher_seller_changed".into(),
            payload: json!({"suspended":true}),
            mandatory: true,
            attempts: 1,
        };
        assert!(voucher_seller_notice_current_tx(&c, &item).unwrap());
        let (_, text) = render(&item, "https://router.example");
        assert!(text.contains("已被平台暂停"));
        assert!(text.ends_with("/vouchers/?view=selling"));
        c.execute(
            "UPDATE market_voucher_seller_suspensions SET suspended=0",
            [],
        )
        .unwrap();
        assert!(!voucher_seller_notice_current_tx(&c, &item).unwrap());
        item.payload = json!({"suspended":false});
        assert!(voucher_seller_notice_current_tx(&c, &item).unwrap());
        let (_, text) = render(&item, "https://router.example");
        assert!(text.contains("已恢复"));
    }

    #[test]
    fn enqueue_is_idempotent_and_rejects_unknown_kinds() {
        let conn = memory();
        for _ in 0..2 {
            enqueue_user_notification_tx(
                &conn,
                "buyer",
                "buyer-1",
                "topup_credited",
                "topup",
                "order-1",
                "topup_credited:order-1",
                json!({ "amountMinor": 2000 }),
                "2026-10-21T00:00:00Z",
            )
            .unwrap();
        }
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM market_notification_outbox",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
        assert!(
            enqueue_user_notification_tx(
                &conn,
                "buyer",
                "buyer-1",
                "nope",
                "topup",
                "o",
                "k",
                json!({}),
                "2026-10-21T00:00:00Z"
            )
            .is_err()
        );
        let feed = feed_tx(&conn, "buyer-1", None).unwrap();
        assert_eq!(feed.unread, 1);
        assert_eq!(feed.items[0].event_kind, "topup_credited");
        assert!(feed_tx(&conn, "buyer-2", None).unwrap().items.is_empty());
    }

    #[test]
    fn owner_signals_reuse_the_operator_alert_outbox() {
        let conn = memory();
        owner_signal_tx(
            &conn,
            "finance_critical_case",
            "wallet",
            "user-1",
            json!({}),
            "2026-10-21T00:00:00Z",
            false,
        )
        .unwrap();
        let (kind, severity): (String, String) = conn
            .query_row(
                "SELECT kind, severity FROM operator_alert_signal_outbox",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(kind, "market_finance_critical_case");
        assert_eq!(severity, "critical");
    }
}
