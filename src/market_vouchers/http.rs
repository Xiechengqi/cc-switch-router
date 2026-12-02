use super::*;
use crate::{ServerState, market_finance_auth as auth};
use axum::{
    Json, Router,
    extract::{ConnectInfo, Query, State},
    http::{HeaderMap, header},
    routing::get,
};
type Reply = Result<([(header::HeaderName, String); 2], Json<Value>), AppError>;
fn reply(value: Value) -> Reply {
    Ok((
        [
            (header::CACHE_CONTROL, "private, no-store".into()),
            (
                header::HeaderName::from_static("x-router-server-time"),
                crate::market_wallet::now(),
            ),
        ],
        Json(value),
    ))
}
pub fn router() -> Router<ServerState> {
    Router::new()
        .route("/v1/public/voucher-listings", get(public_read))
        .route("/v1/market-wallet/vouchers", get(user_read))
        .route(USER_ACTIONS, axum::routing::post(user_write))
        .route("/v1/admin/market-finance/vouchers", get(admin_read))
        .route(
            "/v1/admin/market-finance/vouchers/actions",
            axum::routing::post(admin_write),
        )
}
/// Browsing needs no login; a session, when present, only hides the caller's
/// own listings. Buying still goes through the signed user actions.
async fn public_read(
    State(s): State<ServerState>,
    h: HeaderMap,
    Query(q): Query<read::PublicQuery>,
) -> Reply {
    // A broken session only costs the own-listing filter, never the page.
    let a = crate::api::resolve_router_session(&s, &h)
        .await
        .ok()
        .flatten();
    let c = s.store.conn.lock().await;
    reply(read::public_listings(
        &c,
        a.as_ref().map(|a| a.user_id.as_str()),
        &q,
        &crate::market_wallet::now(),
    )?)
}
async fn user_read(
    State(s): State<ServerState>,
    h: HeaderMap,
    Query(q): Query<read::Query>,
) -> Reply {
    let a = crate::api::resolve_router_session(&s, &h)
        .await?
        .ok_or_else(|| AppError::Unauthorized("Login required".into()))?;
    let c = s.store.conn.lock().await;
    reply(read::get(
        &c,
        &a,
        &q,
        false,
        &Default::default(),
        &crate::market_wallet::now(),
    )?)
}
async fn admin_read(
    State(s): State<ServerState>,
    h: HeaderMap,
    Query(mut q): Query<read::Query>,
) -> Reply {
    let a = crate::api::require_admin_session(&s, &h).await?;
    let owner = crate::api::is_finance_owner(&s.config, &a.email);
    let admins = if owner && q.view == "handlers" {
        s.dynamic.read().await.admin_emails.clone()
    } else {
        Default::default()
    };
    let c = s.store.conn.lock().await;
    if !owner {
        let allowed = trust::dispute_handler_tx(&c, &a.user_id)?;
        if !allowed || !matches!(q.view.as_str(), "orders" | "cases" | "order" | "events") {
            return Err(AppError::Forbidden(
                "Finance owner or dispute-handler access required".into(),
            ));
        }
        if matches!(q.view.as_str(), "order" | "events") {
            let eligible = read::handler_can_read(&c, &a.user_id, &q.id)?;
            if !eligible {
                return Err(missing());
            }
        } else {
            q.view = "cases".into();
        }
    }
    reply(read::get(
        &c,
        &a,
        &q,
        true,
        &admins,
        &crate::market_wallet::now(),
    )?)
}

async fn commit<T: Serialize>(
    s: &ServerState,
    a: &AuthSession,
    h: &HeaderMap,
    command: &T,
    scope: &str,
    apply: impl FnOnce(&Connection, &str) -> Result<Value, AppError>,
) -> Reply {
    let key = h
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .filter(|s| {
            (8..=128).contains(&s.len())
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        })
        .ok_or_else(|| invalid("A valid Idempotency-Key is required"))?;
    let c = s.store.conn.lock().await;
    let tx = c
        .transaction_with_behavior(crate::db::TransactionBehavior::Immediate)
        .storage()?;
    let time = crate::market_wallet::now();
    auth::require_live_session_tx(&tx, a, &time)?;
    verified(&tx, &a.user_id)?;
    let value = apply_once(&tx, a, key, scope, command, &time, apply)?;
    tx.commit().storage()?;
    reply(value)
}
pub(super) fn apply_once<T: Serialize>(
    tx: &Connection,
    a: &AuthSession,
    key: &str,
    scope: &str,
    command: &T,
    time: &str,
    apply: impl FnOnce(&Connection, &str) -> Result<Value, AppError>,
) -> Result<Value, AppError> {
    let proof = a
        .financial_proof_id
        .as_deref()
        .ok_or_else(|| AppError::Forbidden("Signed wallet request required".into()))?;
    let encoded =
        serde_json::to_vec(&(scope, command)).map_err(|_| invalid("Invalid voucher command"))?;
    let fingerprint = digest(encoded);
    let value = if let Some((old, receipt)) = read::saved_receipt(tx, &a.user_id, key)? {
        if old != fingerprint {
            return Err(conflict("Idempotency key belongs to different terms"));
        }
        receipt
    } else {
        let value = apply(tx, time)?;
        let object = value["id"]
            .as_str()
            .ok_or_else(|| AppError::Internal("Missing voucher receipt".into()))?;
        tx.execute("INSERT INTO market_voucher_receipts(actor,request_key,fingerprint,object_id,proof_id,created_at) VALUES(?1,?2,?3,?4,?5,?6)",params![a.user_id,key,fingerprint,object,proof,time]).storage()?;
        value
    };
    Ok(value)
}
async fn user_write(
    State(s): State<ServerState>,
    ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>,
    h: HeaderMap,
    Json(request): Json<SignedCommand<Action>>,
) -> Reply {
    let a = auth::write_session(&s, &h).await?;
    if request.actor != a.user_id {
        return Err(conflict("Wallet account changed; reload before continuing"));
    }
    let input = request.command;
    let ip = crate::client_meta::extract_client_metadata(&h, peer)
        .ip
        .unwrap_or_else(|| peer.ip().to_string());
    commit(&s, &a, &h, &input, "user", |c, t| {
        confirm(c, &a, input.risk(c, &a)?)?;
        match &input {
            Action::Issue {
                face_minor,
                quantity,
            } => cards::issue(c, &a, *face_minor, *quantity, t),
            Action::RedeemCard { card_id } => {
                cards::redeem(c, &a, cards::Credential::Held(card_id), t)
            }
            Action::RedeemCode { code } => cards::redeem(c, &a, cards::Credential::Bearer(code), t),
            Action::RedeemHeld {
                face_minor,
                quantity,
            } => cards::redeem_held(c, &a, &pick_held(c, &a.user_id, *face_minor, *quantity)?, t),
            Action::PrepareExport {
                face_minor,
                quantity,
            } => cards::prepare(c, &a, &pick_held(c, &a.user_id, *face_minor, *quantity)?, t),
            Action::ActivateExport { export_id, token } => {
                cards::activate(c, &a, export_id, token, t)
            }
            Action::CancelExport { export_id } => cards::cancel(c, &a, export_id, t),
            Action::SavePayment { version, payment } => {
                orders::save_payment(c, &a, *version, payment, t)
            }
            Action::Publish {
                face_minor,
                quantity,
                multiplier_bps,
            } => orders::publish(
                c,
                &a,
                &pick_held(c, &a.user_id, *face_minor, *quantity)?,
                *multiplier_bps,
                t,
            ),
            Action::Reprice {
                listing_id,
                version,
                multiplier_bps,
            } => orders::reprice(c, &a, listing_id, *version, *multiplier_bps, t),
            Action::Delist {
                listing_id,
                version,
            } => orders::delist(c, &a, listing_id, *version, t),
            Action::Restock {
                listing_id,
                version,
                quantity,
            } => {
                let face = orders::own_listing(c, &a, listing_id, *version)?;
                orders::restock(
                    c,
                    &a,
                    listing_id,
                    *version,
                    &pick_held(c, &a.user_id, face, *quantity)?,
                    t,
                )
            }
            Action::Withdraw {
                listing_id,
                version,
                quantity,
            } => orders::withdraw(c, &a, listing_id, *version, *quantity, t),
            Action::Buy {
                listing_id,
                version,
                quantity,
                price_minor,
            } => orders::buy(c, &a, listing_id, *version, *quantity, *price_minor, &ip, t),
            Action::Order {
                order_id,
                version,
                operation,
                note,
            } => orders::act(c, &a, order_id, *version, *operation, note.as_deref(), t),
        }
    })
    .await
}
async fn admin_write(
    State(s): State<ServerState>,
    h: HeaderMap,
    Json(request): Json<SignedCommand<AdminAction>>,
) -> Reply {
    let a = auth::write_admin_session(&s, &h).await?;
    if request.actor != a.user_id {
        return Err(conflict("Wallet account changed; reload before continuing"));
    }
    let input = request.command;
    let owner = crate::api::is_finance_owner(&s.config, &a.email);
    if !owner && !matches!(input, AdminAction::Resolve { .. }) {
        return Err(AppError::Forbidden("Finance owner required".into()));
    }
    // Admin membership lives in dynamic config, so check it before the transaction.
    if let AdminAction::Handler { email, enabled, .. } = &input {
        let email = email.trim().to_ascii_lowercase();
        if *enabled
            && (!s.dynamic.read().await.is_admin(&email)
                || crate::api::is_finance_owner(&s.config, &email))
        {
            return Err(invalid("Grant only to another existing administrator"));
        }
    }
    commit(&s, &a, &h, &input, "admin", |conn, time| {
        confirm(conn, &a, Risk::Immediate)?;
        match &input {
            AdminAction::Policy {
                version, outstanding_minor, payment_minutes,
                min_multiplier_bps, max_multiplier_bps,
            } => {
                if !(100..=100_000_000).contains(outstanding_minor)
                    || !(5..=60).contains(payment_minutes)
                {
                    return Err(invalid("Invalid voucher policy"));
                }
                multiplier(*min_multiplier_bps)?;
                multiplier(*max_multiplier_bps)?;
                if min_multiplier_bps > max_multiplier_bps {
                    return Err(invalid("The lowest multiplier must not exceed the highest"));
                }
                // Listings outside a narrowed range sell at the nearest bound.
                let count = conn.execute(
                    "UPDATE market_voucher_policy
                     SET version=version+1, outstanding_minor=?2, payment_minutes=?3,
                         min_multiplier_bps=?4, max_multiplier_bps=?5
                     WHERE id=1 AND version=?1",
                    params![version, outstanding_minor, payment_minutes, min_multiplier_bps, max_multiplier_bps],
                ).storage()?;
                changed(count, 1)?;
                record(conn, "policy", "wallet", "policy", Some(&a), &json!(input).to_string(), time)?;
                Ok(json!({"id": "wallet"}))
            }
            AdminAction::Freeze { card_id, version, frozen, reason } => {
                let reason = bounded(reason, 800)?;
                let count = conn.execute(
                    "UPDATE market_voucher_cards SET frozen=?3, version=version+1
                     WHERE id=?1 AND version=?2 AND state!='redeemed' AND frozen!=?3
                       AND NOT EXISTS(SELECT 1 FROM market_voucher_orders o
                           WHERE o.id=market_voucher_cards.order_id AND (o.buyer=?4 OR o.seller=?4))",
                    params![card_id, version, frozen, a.user_id],
                ).storage()?;
                changed(count, 1)?;
                let action = if *frozen { "freeze" } else { "unfreeze" };
                record(conn, "card", card_id, action, Some(&a), reason, time)?;
                Ok(json!({"id": card_id}))
            }
            AdminAction::Resolve { order_id, version, decision, reason } => {
                if !owner && !trust::dispute_handler_tx(conn, &a.user_id)? {
                    return Err(AppError::Forbidden("Dispute-handler grant required".into()));
                }
                orders::resolve(conn, &a, order_id, *version, *decision, reason, time)
            }
            AdminAction::Handler { email, version, enabled } => trust::set_dispute_handler_tx(
                conn, &a.user_id, &email.trim().to_ascii_lowercase(), *version, *enabled, time,
            ),
            AdminAction::Suspend { user_id, version, suspended, reason } => {
                if *user_id == a.user_id {
                    return Err(invalid("Choose another seller"));
                }
                trust::set_suspension_tx(conn, &a.user_id, user_id, *version, *suspended, reason, time)
            }
        }
    }).await
}
