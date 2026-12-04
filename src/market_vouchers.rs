//! Fully funded, transferable wallet vouchers. Only issuance and redemption
//! change wallet balances. A sale moves exclusive custody of specific cards.
use crate::db::{Connection, OptionalExtension, params};
use crate::error::AppError;
use crate::market_security::Risk;
use crate::market_wallet::{units_from_minor, wallet_snapshot_tx};
use crate::market_wallet_policy::WalletPolicy;
use crate::models::AuthSession;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

mod audit;
mod cards;
mod http;
mod listings;
mod orders;
mod read;
#[cfg(test)]
mod tests;
mod trust;
pub(crate) use audit::{audit_tx, evidence_broken_tx};
pub use http::router;

const FACES: [i64; 5] = [100, 1000, 2000, 5000, 10000];
const MAX_BATCH: usize = 100;
const USER_ACTIONS: &str = "/v1/market-wallet/vouchers/actions";

trait Storage<T> {
    fn storage(self) -> Result<T, AppError>;
}
impl<T> Storage<T> for crate::db::Result<T> {
    fn storage(self) -> Result<T, AppError> {
        self.map_err(crate::market_wallet_policy::db_error(
            "wallet voucher storage",
        ))
    }
}
fn invalid(message: &str) -> AppError {
    AppError::BadRequest(message.into())
}
fn conflict(message: &str) -> AppError {
    AppError::Conflict(message.into())
}
fn missing() -> AppError {
    AppError::NotFound("Voucher record unavailable".into())
}
fn changed(count: usize, expected: usize) -> Result<(), AppError> {
    if count != expected {
        return Err(conflict("Inventory or terms changed; refresh and review"));
    }
    Ok(())
}
fn id() -> String {
    format!(
        "{:016x}{}",
        Utc::now().timestamp_micros(),
        Uuid::new_v4().simple()
    )
}
fn digest(input: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(input))
}
fn parse_time(time: &str) -> Result<DateTime<chrono::FixedOffset>, AppError> {
    DateTime::parse_from_rfc3339(time).map_err(|_| invalid("Invalid transaction time"))
}
fn after(time: &str, minutes: i64) -> Result<String, AppError> {
    Ok((parse_time(time)? + Duration::minutes(minutes)).to_rfc3339())
}
/// A trimmed free-text field of at most `max` characters. Line breaks are
/// stored as "\n" (browsers submit textarea breaks as "\r\n"); tabs are
/// kept; other control characters are refused. Store the returned text.
fn bounded(value: &str, max: usize) -> Result<String, AppError> {
    let text = value.replace("\r\n", "\n").replace('\r', "\n");
    let text = text.trim();
    if text.is_empty()
        || text.chars().count() > max
        || text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        return Err(invalid("Invalid text field"));
    }
    Ok(text.to_owned())
}
fn selection(ids: &[String]) -> Result<(), AppError> {
    use std::collections::HashSet;
    if ids.is_empty()
        || ids.len() > MAX_BATCH
        || ids
            .iter()
            .any(|s| s.len() != 48 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
    {
        return Err(invalid("Select between 1 and 100 distinct cards"));
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignedCommand<T> {
    actor: String,
    command: T,
}
/// The key ring that seals card codes and keys their lookup tags.
type Vault = crate::market_payments::MarketPaymentsRuntime;
/// How buyers pay a seller: one setup per seller, copied onto each of their
/// listings so orders can snapshot it.
#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Payment {
    currency: String,
    method: String,
    instructions: String,
    qr: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Action {
    /// Issues cards from the caller's balance; with `list_multiplier_bps` the
    /// new cards are listed at that price in the same step.
    Issue {
        face_minor: i64,
        quantity: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        list_multiplier_bps: Option<i64>,
    },
    /// Redeems a code: anyone holding it may redeem an unused or listed card.
    RedeemCode { code: String },
    /// Redeems the caller's own unused cards into their wallet.
    RedeemCards { card_ids: Vec<String> },
    /// Shows the codes of the caller's unused cards (one flip or an export).
    RevealCodes { card_ids: Vec<String> },
    /// Creates or replaces the seller's payment setup (version 0 creates it)
    /// and copies it onto their active listings.
    SavePayment { version: i64, payment: Payment },
    /// Lists unused cards, priced at the face value (at the live rate in CNY)
    /// times `multiplier_bps`, paid through the seller's payment setup. Each
    /// card joins the seller's listing for its face and multiplier (a price
    /// tier), and its code is replaced so no copy seen before stays valid.
    ListCards {
        card_ids: Vec<String>,
        multiplier_bps: i64,
    },
    /// Moves listed cards to another price tier.
    RepriceCards {
        card_ids: Vec<String>,
        multiplier_bps: i64,
    },
    /// Returns listed cards that no order holds to the seller's unused cards.
    UnlistCards { card_ids: Vec<String> },
    /// `price_minor` is the unit price the buyer saw; a rate move since then
    /// refuses the order so they review the new price.
    Buy {
        listing_id: String,
        version: i64,
        quantity: i64,
        price_minor: i64,
    },
    Order {
        order_id: String,
        version: i64,
        operation: orders::Operation,
        note: Option<String>,
    },
}
#[derive(Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum AdminAction {
    Policy {
        version: i64,
        outstanding_minor: i64,
        payment_minutes: i64,
        min_multiplier_bps: i64,
        max_multiplier_bps: i64,
    },
    Freeze {
        card_id: String,
        version: i64,
        frozen: bool,
        reason: String,
    },
    Resolve {
        order_id: String,
        version: i64,
        decision: orders::Decision,
        reason: String,
    },
    /// Grant or revoke an independent dispute handler (another administrator).
    Handler {
        email: String,
        version: i64,
        enabled: bool,
    },
    Suspend {
        user_id: String,
        version: i64,
        suspended: bool,
        reason: String,
    },
}

/// Issuing, marketplace sales and exports are always open. The legacy
/// `issuing`/`trading`/`exporting` columns are no longer read; the wallet
/// transfer pause stops new trades and exports in an emergency.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Policy {
    version: i64,
    outstanding_minor: i64,
    payment_minutes: i64,
    /// The range a seller's price multiplier may take (10000 = face value).
    min_multiplier_bps: i64,
    max_multiplier_bps: i64,
}
fn policy(c: &Connection) -> Result<Policy, AppError> {
    c.query_row(
        "SELECT version,outstanding_minor,payment_minutes,min_multiplier_bps,max_multiplier_bps FROM market_voucher_policy WHERE id=1",
        [],
        |r| {
            Ok(Policy {
                version: r.get(0)?,
                outstanding_minor: r.get(1)?,
                payment_minutes: r.get(2)?,
                min_multiplier_bps: r.get(3)?,
                max_multiplier_bps: r.get(4)?,
            })
        },
    )
    .storage()
}
/// Multipliers are whole hundredths (0.01x) between these bounds.
const MULTIPLIER_STEP_BPS: i64 = 100;
const MULTIPLIER_LIMITS_BPS: std::ops::RangeInclusive<i64> = 100..=100_000;
fn multiplier(bps: i64) -> Result<(), AppError> {
    if !MULTIPLIER_LIMITS_BPS.contains(&bps) || bps % MULTIPLIER_STEP_BPS != 0 {
        return Err(invalid("Choose a price multiplier in hundredths"));
    }
    Ok(())
}
/// What a listing costs now: the face value, converted at the verified
/// USD/CNY rate for CNY, times the seller's multiplier clamped to the Owner's
/// range. CNY has no price while the rate feed is stale.
struct Pricing {
    min_bps: i64,
    max_bps: i64,
    /// The verified rate, when fresh.
    rate_micros: Option<i64>,
    /// The last rate fetched, fresh or not (else the built-in one), for the
    /// price a listing stores as a record when its terms change.
    last_rate_micros: i64,
}
impl Pricing {
    fn load(c: &Connection, time: &str) -> Result<Self, AppError> {
        Self::with_policy(c, &policy(c)?, time)
    }
    /// `load` with the market policy already read.
    fn with_policy(c: &Connection, p: &Policy, time: &str) -> Result<Self, AppError> {
        let now = parse_time(time)?.timestamp();
        let cached = c
            .query_row(
                "SELECT rate_micros,source_timestamp FROM market_fx_rate_cache WHERE id=1",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()
            .storage()?;
        let rate = cached
            .filter(|&(rate_micros, source)| {
                crate::market_fx::MarketFxSnapshot {
                    rate_micros,
                    source_timestamp: Some(source),
                    fetched_at: None,
                }
                .is_fresh_at(now)
            })
            .map(|(rate, _)| rate);
        Ok(Self {
            min_bps: p.min_multiplier_bps,
            max_bps: p.max_multiplier_bps.max(p.min_multiplier_bps),
            rate_micros: rate,
            last_rate_micros: cached.map_or(
                crate::market_common::DEFAULT_USD_CNY_RATE_MICROS,
                |(rate, _)| rate,
            ),
        })
    }
    fn effective(&self, bps: i64) -> i64 {
        bps.clamp(self.min_bps, self.max_bps)
    }
    /// The rate a currency is priced at: 1.0 for USD, the live rate for CNY.
    fn rate(&self, currency: &str) -> Option<i64> {
        match currency {
            "USD" => Some(1_000_000),
            "CNY" => self.rate_micros,
            _ => None,
        }
    }
    /// Unit price in the currency's minor unit, rounded half up, at least 1.
    fn unit(&self, face_minor: i64, currency: &str, bps: i64) -> Option<i64> {
        priced(face_minor, self.rate(currency)?, self.effective(bps))
    }
    /// The unit price kept on the listing row as a record: it uses the last
    /// rate even when stale, so a CNY listing always has one.
    fn stored(&self, face_minor: i64, currency: &str, bps: i64) -> i64 {
        let rate = match currency {
            "CNY" => self.last_rate_micros,
            _ => 1_000_000,
        };
        priced(face_minor, rate, self.effective(bps)).unwrap_or(1)
    }
}
fn priced(face_minor: i64, rate_micros: i64, bps: i64) -> Option<i64> {
    let product = i128::from(face_minor) * i128::from(rate_micros) * i128::from(bps);
    let scale = 10_000_000_000_i128;
    i64::try_from((product + scale / 2) / scale)
        .ok()
        .map(|p| p.max(1))
}
fn verified(c: &Connection, user: &str) -> Result<(), AppError> {
    let ok:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM users WHERE id=?1 AND status='active' AND email_verified_at IS NOT NULL)",params![user],|r|r.get(0)).storage()?;
    if !ok {
        return Err(AppError::Forbidden(
            "An active verified wallet account is required".into(),
        ));
    }
    Ok(())
}
fn safe(c: &Connection, user: &str) -> Result<(), AppError> {
    crate::market_reconcile::ensure_finance_scopes_safe_tx(
        c,
        &[crate::market_reconcile::FinanceScope::User(user)],
    )
}
fn mintable(c: &Connection, user: &str, time: &str) -> Result<i64, AppError> {
    let available = wallet_snapshot_tx(c, user)?.available_units;
    let due = crate::market_platform_contracts::prior_due_funding_units_tx(c, user, None, time)?;
    Ok(available.saturating_sub(due).max(0))
}
/// The wallet policy, when wallet outflows are open.
fn transferable(c: &Connection) -> Result<WalletPolicy, AppError> {
    let policy = crate::market_wallet_policy::policy_tx(c)?;
    if !policy.transfers_enabled || policy.transfers_paused {
        return Err(conflict("Wallet transfers are paused"));
    }
    Ok(policy)
}
pub(crate) fn outgoing_units_tx(c: &Connection, user: &str, time: &str) -> Result<i64, AppError> {
    let minor: i64 = c.query_row("SELECT COALESCE(SUM(minor),0) FROM market_voucher_flow WHERE sender=?1 AND (settled_at IS NULL OR date(settled_at)>=date(?2))",params![user,time],|r|r.get(0)).storage()?;
    // `units_from_minor` refuses 0, and most accounts have no voucher outflow.
    if minor <= 0 {
        return Ok(0);
    }
    units_from_minor(minor)
}
/// What `user` may still send out today, in money units: ordinary transfers
/// and voucher outflows share one daily wallet outflow budget.
fn outflow_remaining(
    c: &Connection,
    policy: &WalletPolicy,
    user: &str,
    time: &str,
) -> Result<i64, AppError> {
    let ordinary:i64=c.query_row("SELECT COALESCE(SUM(amount_units),0) FROM market_wallet_transfer_commitments WHERE sender_user_id=?1 AND date(created_at)>=date(?2)",params![user,time],|r|r.get(0)).storage()?;
    Ok(units_from_minor(policy.transfer_daily_max_minor)?
        .saturating_sub(ordinary)
        .saturating_sub(outgoing_units_tx(c, user, time)?))
}
/// Whether one outflow of `minor` fits under the single-transfer cap and the
/// `remaining` daily budget (from `outflow_remaining`).
fn outflow_fits(policy: &WalletPolicy, minor: i64, remaining: i64) -> Result<bool, AppError> {
    Ok(minor <= policy.transfer_max_minor && units_from_minor(minor)? <= remaining)
}
fn allow_outgoing(c: &Connection, user: &str, minor: i64, time: &str) -> Result<(), AppError> {
    let policy = transferable(c)?;
    let remaining = outflow_remaining(c, &policy, user, time)?;
    if !outflow_fits(&policy, minor, remaining)? {
        return Err(conflict("Shared wallet outflow limit exceeded"));
    }
    Ok(())
}
/// SQL for "the seller left a paid order unanswered for over an hour", with
/// the seller and the current time as SQL expressions. A dispute either party
/// opened waits on a dispute handler, not on the seller, so it doesn't count.
/// An order the housekeeper escalated after a day of silence still does:
/// waiting it out must not lift the block.
fn overdue_sql(seller: &str, time: &str) -> String {
    format!(
        "EXISTS(SELECT 1 FROM market_voucher_orders p WHERE p.seller={seller} AND p.state IN('paid','disputed') AND julianday(p.paid_at)<=julianday({time})-1.0/24
            AND (p.state='paid' OR EXISTS(SELECT 1 FROM market_voucher_events e WHERE e.object_kind='order' AND e.object_id=p.id AND e.action='escalated')))"
    )
}
fn record(
    c: &Connection,
    kind: &str,
    object: &str,
    action: &str,
    actor: Option<&AuthSession>,
    note: &str,
    time: &str,
) -> Result<(), AppError> {
    c.execute("INSERT INTO market_voucher_events(object_kind,object_id,action,actor,proof_id,note,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7)",
        params![kind,object,action,actor.map(|a|a.user_id.as_str()),actor.and_then(|a|a.financial_proof_id.as_deref()),note,time]).storage()?;
    Ok(())
}
fn amount_risk(minor: i64, small: Risk) -> Risk {
    if minor >= crate::market_security::LARGE_AMOUNT_MINOR {
        Risk::Immediate
    } else {
        small
    }
}
impl Action {
    fn risk(&self, c: &Connection, actor: &AuthSession) -> Result<Risk, AppError> {
        let risk = match self {
            Self::Issue {
                face_minor,
                quantity,
                ..
            } => amount_risk(face_minor.saturating_mul(*quantity), Risk::None),
            // A bulk reveal of $500 or more needs the password; a smaller one
            // (a single flip) only the device signature.
            Self::RevealCodes { card_ids } => {
                let ids = card_ids.iter().take(MAX_BATCH).collect::<Vec<_>>();
                let ids = serde_json::to_string(&ids).map_err(|_| invalid("Invalid card list"))?;
                let total: i64 = c.query_row("SELECT COALESCE(SUM(v.face_minor),0) FROM market_voucher_cards v WHERE v.id IN(SELECT DISTINCT value FROM json_each(?1)) AND v.holder=?2 AND v.state='held'",params![ids,actor.user_id],|r|r.get(0)).storage()?;
                amount_risk(total, Risk::None)
            }
            Self::Order {
                order_id,
                operation: orders::Operation::Deliver,
                ..
            } => {
                let total=c.query_row("SELECT quantity*face_minor FROM market_voucher_orders WHERE id=?1 AND seller=?2 AND state IN('paid','disputed')",params![order_id,actor.user_id],|r|r.get(0)).optional().storage()?;
                total.map_or(Risk::None, |n| amount_risk(n, Risk::None))
            }
            _ => Risk::None,
        };
        Ok(risk)
    }
}
pub(crate) fn request_risk_tx(
    c: &Connection,
    actor: &AuthSession,
    body: &[u8],
) -> Result<Risk, AppError> {
    serde_json::from_slice::<SignedCommand<Action>>(body)
        .map_err(|_| invalid("Invalid voucher request"))?
        .command
        .risk(c, actor)
}
fn confirm(c: &Connection, a: &AuthSession, risk: Risk) -> Result<(), AppError> {
    crate::market_security::require_confirmed_tx(c, a, risk)?;
    if risk == Risk::Immediate {
        crate::market_security::require_password_tx(c, &a.user_id)?;
    }
    Ok(())
}

pub(crate) fn housekeeping_tx(c: &Connection, vault: &Vault, time: &str) -> Result<(), AppError> {
    cards::backfill_codes(c, vault)?;
    cards::prune_failures(c, time)?;
    trust::prune_attempts_tx(c, time)?;
    orders::expire_orders(c, time)
}
/// Expires unpaid orders and gives older cards their codes every 30 seconds.
pub(crate) async fn run_housekeeping(
    store: crate::store::AppStore,
    vault: std::sync::Arc<Vault>,
    mut shutdown: tokio::sync::watch::Receiver<bool>,
) {
    let mut timer = tokio::time::interval(std::time::Duration::from_secs(30));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _ = timer.tick() => {
                let result = {
                    let conn = store.conn.lock().await;
                    conn.transaction_with_behavior(crate::db::TransactionBehavior::Immediate)
                        .storage()
                        .and_then(|tx| {
                            housekeeping_tx(&tx, &vault, &crate::market_wallet::now())?;
                            tx.commit().storage()
                        })
                };
                if let Err(error) = result {
                    tracing::warn!(%error, "voucher housekeeping deferred");
                }
            }
            changed = shutdown.changed() => {
                if changed.is_err() || *shutdown.borrow() { break; }
            }
        }
    }
}
