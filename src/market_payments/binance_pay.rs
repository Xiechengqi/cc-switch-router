//! Binance Pay top-ups into the platform wallet.
//!
//! Buyers pay a whole USD amount as exactly the same number of USDT or USDC
//! to a personal Binance account the Owner registered with a read-only API
//! key. Nothing is created at Binance: the Router polls each account's Pay
//! history through that account's own socks5h egress and matches incoming
//! transfers to orders by (account, currency, amount, time window). One
//! pending order holds each (account, currency, amount) slot, so a match is
//! never ambiguous; when every account's slot is busy that currency is
//! unavailable for that amount. A buyer may also paste the Binance order ID.
//!
//! Anything that is not an exact, in-window C2C transfer of the right coin is
//! held for the Owner, who credits or dismisses it from the Binance Pay
//! settings panel. Read-only keys cannot refund; refunds happen off-platform.
//!
//! The channel row reuses the DujiaoPay channel tables (rollout, settings,
//! revision) so quotes, the wallet policy and the rollout switch work as for
//! any channel. Its revision carries a sealed placeholder secret with key id
//! [`KEY_ID`]; the DujiaoPay client refuses that key, so no gateway call can
//! ever be made for a Binance channel or order.

use std::sync::LazyLock;

use super::*;

mod client;

use self::client::{
    ApiError, Client as BinanceClient, Credentials as BinanceCredentials, PAGE_LIMIT,
    PayTransaction, WindowCollector, parse_decimal_units, value_as_identifier,
};

pub(super) const GATEWAY_KIND: &str = "binance_pay";
/// The DujiaoPay key id stored on the placeholder revision. `dujiaopay`
/// refuses to sign any request with it.
pub(super) const KEY_ID: &str = "binance_pay";
const CHAIN: &str = "binance_pay";
const DISPLAY_NAME: &str = "Binance Pay";

const PAY_WINDOW_MINUTES: i64 = 15;
const GRACE_MINUTES: i64 = 10;
/// An order expires once polling has covered its grace end, or this long
/// after it when polling is failing.
const FORCE_EXPIRE_MINUTES: i64 = 30;
const SLOT_COOLDOWN_SECS: i64 = 300;

const TICK_SECS: u64 = 3;
const ACTIVE_CADENCE_SECS: i64 = 5;
const IDLE_CADENCE_SECS: i64 = 60;
const FAILING_CADENCE_SECS: i64 = 300;
const FORCED_MIN_GAP_SECS: i64 = 2;
const LEASE_SECS: i64 = 90;
/// Each Pay history call costs 3000 UID weight; 16 calls stay far below the
/// per-minute UID budget even when an account pages through a backlog.
const MAX_QUERIES_PER_POLL: usize = 16;
const QUERY_SPACING_MS: u64 = 1_250;
const WINDOW_OVERLAP_MS: i64 = 10 * 60 * 1_000;
const MAX_WINDOW_MS: i64 = 60 * 60 * 1_000;
const LOOKBACK_CAP_MS: i64 = 7 * 24 * 60 * 60 * 1_000;
const CATCH_UP_LAG_MS: i64 = 10 * 60 * 1_000;
const FAILING_AFTER: i64 = 3;
const MAX_BACKOFF_SECS: u64 = 600;
const RATE_LIMIT_BACKOFF_SECS: u64 = 60;

const MATCH_SKEW_MS: i64 = 60_000;
const FUTURE_TOLERANCE_MS: i64 = 120_000;
const CLAIM_ACTIVE_MINUTES: i64 = 30;
const CLAIM_MAX_AGE_HOURS: i64 = 24;
const RISK_RETRY_SECS: i64 = 60;
const WINDOW_CANDIDATES: i64 = 50;

const PAYER_DOMAIN: &str = "binance-pay-payer:v1";
const OPEN_ORDER_STATUSES: &str =
    "('created', 'creating', 'create_unknown', 'pending', 'verifying')";
const RISK_REASONS: [&str; 3] = [
    "topup_velocity_exceeded",
    "topup_circuit_open",
    "topup_user_credit_limit",
];

/// Wakes the poller after a new order, a claim or a buyer recheck.
static WAKE: LazyLock<tokio::sync::Notify> = LazyLock::new(tokio::sync::Notify::new);
/// One HTTP client (and connection pool) per account credential revision.
static CLIENTS: LazyLock<Mutex<HashMap<(String, i64), BinanceClient>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
/// Accounts Binance asked us to leave alone until the given instant.
static BACKOFF: LazyLock<Mutex<HashMap<String, Instant>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(super) fn wake() {
    WAKE.notify_one();
}

// ---------------------------------------------------------------------------
// Small helpers

#[derive(Clone, Copy, PartialEq, Eq)]
enum Currency {
    Usdt,
    Usdc,
}

impl Currency {
    const ALL: [Currency; 2] = [Currency::Usdt, Currency::Usdc];

    fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_uppercase().as_str() {
            "USDT" => Some(Self::Usdt),
            "USDC" => Some(Self::Usdc),
            _ => None,
        }
    }

    fn code(self) -> &'static str {
        match self {
            Self::Usdt => "USDT",
            Self::Usdc => "USDC",
        }
    }

    fn token_id(self) -> &'static str {
        match self {
            Self::Usdt => "binance-usdt",
            Self::Usdc => "binance-usdc",
        }
    }
}

fn parse_time(value: &str) -> Option<chrono::DateTime<Utc>> {
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|time| time.with_timezone(&Utc))
}

fn time_ms(value: &str) -> Option<i64> {
    parse_time(value).map(|time| time.timestamp_millis())
}

fn ms_to_rfc3339(ms: i64) -> Option<String> {
    chrono::DateTime::<Utc>::from_timestamp_millis(ms).map(|time| time.to_rfc3339())
}

fn whole_amount(amount_minor: i64) -> String {
    (amount_minor / 100).to_string()
}

fn account_aad(account_id: &str, revision: i64, field: &str) -> String {
    format!("binance-pay:v1:{account_id}:{revision}:{field}")
}

fn invalid(code: &'static str, message: &str) -> AppError {
    AppError::coded_bad_request(code, message, serde_json::json!({}))
}

fn verify_failed(error: &ApiError) -> AppError {
    AppError::Coded {
        status: StatusCode::UNPROCESSABLE_ENTITY,
        code: "MARKET_BINANCE_PAY_VERIFY_FAILED",
        message: format!("Binance account verification failed: {}", error.code),
        details: serde_json::json!({ "reason": error.code }),
    }
}

fn binance_id(value: &str) -> Option<String> {
    let value = value.trim();
    if !(8..=20).contains(&value.len()) || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value_as_identifier(&serde_json::Value::String(value.to_owned()))
}

fn payer_tags(runtime: &MarketPaymentsRuntime, uid: &str) -> Vec<String> {
    runtime.cipher.lookup_tags(PAYER_DOMAIN, uid)
}

// ---------------------------------------------------------------------------
// Owner input validation

fn validate_label(value: &str) -> Result<String, AppError> {
    let value = value.trim();
    let count = value.chars().count();
    if count == 0 || count > 40 || value.chars().any(char::is_control) {
        return Err(invalid(
            "MARKET_BINANCE_PAY_LABEL_INVALID",
            "label must be 1-40 characters",
        ));
    }
    Ok(value.to_owned())
}

fn validate_api_field(value: &str, code: &'static str) -> Result<Zeroizing<String>, AppError> {
    let value = value.trim();
    if !(16..=128).contains(&value.len()) || !value.bytes().all(|byte| byte.is_ascii_alphanumeric())
    {
        return Err(invalid(
            code,
            "API key and secret must be 16-128 letters or digits",
        ));
    }
    Ok(Zeroizing::new(value.to_owned()))
}

fn validate_uid(value: &str) -> Result<String, AppError> {
    let value = value.trim();
    if !(6..=20).contains(&value.len()) || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(invalid(
            "MARKET_BINANCE_PAY_UID_INVALID",
            "Binance UID must be 6-20 digits",
        ));
    }
    value_as_identifier(&serde_json::Value::String(value.to_owned())).ok_or_else(|| {
        invalid(
            "MARKET_BINANCE_PAY_UID_INVALID",
            "Binance UID must be 6-20 digits",
        )
    })
}

/// A socks5 proxy URL normalized to `socks5h://` (DNS resolves at the
/// proxy, so the Router host never looks up Binance), plus a display hint
/// without credentials.
fn normalize_proxy(raw: &str) -> Result<(Zeroizing<String>, String), AppError> {
    let bad = || {
        invalid(
            "MARKET_BINANCE_PAY_PROXY_INVALID",
            "proxy must look like socks5h://user:pass@host:port",
        )
    };
    let raw = Zeroizing::new(raw.trim().to_owned());
    if raw.is_empty() || raw.len() > 512 {
        return Err(bad());
    }
    let url = url::Url::parse(&raw).map_err(|_| bad())?;
    if !matches!(url.scheme(), "socks5" | "socks5h")
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "" | "/")
    {
        return Err(bad());
    }
    let host = url
        .host_str()
        .filter(|host| !host.is_empty())
        .ok_or_else(bad)?;
    let port = url.port().ok_or_else(bad)?;
    let credentials = match (url.username(), url.password()) {
        ("", None) => String::new(),
        ("", Some(_)) => return Err(bad()),
        (user, None) => format!("{user}@"),
        (user, Some(password)) => format!("{user}:{password}@"),
    };
    let hint = if credentials.is_empty() {
        format!("socks5h://{host}:{port}")
    } else {
        format!("socks5h://***@{host}:{port}")
    };
    Ok((
        Zeroizing::new(format!("socks5h://{credentials}{host}:{port}")),
        hint,
    ))
}

fn validate_receive_link(value: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let bad = || {
        invalid(
            "MARKET_BINANCE_PAY_LINK_INVALID",
            "receive link must be an https://*.binance.com link",
        )
    };
    if value.len() > 512 {
        return Err(bad());
    }
    let url = url::Url::parse(value).map_err(|_| bad())?;
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    if url.scheme() != "https"
        || !(host == "binance.com" || host.ends_with(".binance.com"))
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(bad());
    }
    Ok(Some(url.to_string()))
}

fn validate_email(value: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    if value.len() > 254
        || !value.contains('@')
        || value
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return Err(invalid(
            "MARKET_BINANCE_PAY_EMAIL_INVALID",
            "receive email is invalid",
        ));
    }
    Ok(Some(value.to_owned()))
}

fn key_hint(api_key: &str) -> String {
    let tail: String = api_key
        .chars()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("…{tail}")
}

// ---------------------------------------------------------------------------
// Sealed account secrets

struct SealedAccount {
    id: String,
    credential_revision: i64,
    key_version: i64,
    api_key: (String, String),
    api_secret: (String, String),
    proxy: (String, String),
}

const SEALED_COLUMNS: &str = "id, credential_revision, key_version, api_key_ciphertext,
    api_key_nonce, api_secret_ciphertext, api_secret_nonce, proxy_ciphertext, proxy_nonce";

fn sealed_row(row: &crate::db::Row<'_>) -> crate::db::Result<SealedAccount> {
    Ok(SealedAccount {
        id: row.get(0)?,
        credential_revision: row.get(1)?,
        key_version: row.get(2)?,
        api_key: (row.get(3)?, row.get(4)?),
        api_secret: (row.get(5)?, row.get(6)?),
        proxy: (row.get(7)?, row.get(8)?),
    })
}

fn read_sealed_tx(conn: &Connection, account_id: &str) -> Result<SealedAccount, AppError> {
    conn.query_row(
        &format!("SELECT {SEALED_COLUMNS} FROM market_binance_pay_accounts WHERE id = ?1"),
        params![account_id],
        sealed_row,
    )
    .optional()
    .map_err(db_error("read Binance Pay account secrets"))?
    .ok_or_else(|| AppError::NotFound("Binance Pay account not found".into()))
}

struct AccountSecrets {
    credentials: BinanceCredentials,
    proxy: Zeroizing<String>,
}

fn open_secrets(
    runtime: &MarketPaymentsRuntime,
    sealed: &SealedAccount,
) -> Result<AccountSecrets, AppError> {
    let open = |field: &str, (ciphertext, nonce): &(String, String)| {
        runtime.cipher.open(
            ciphertext,
            nonce,
            &account_aad(&sealed.id, sealed.credential_revision, field),
            sealed.key_version,
        )
    };
    Ok(AccountSecrets {
        credentials: BinanceCredentials {
            api_key: open("api_key", &sealed.api_key)?,
            api_secret: open("api_secret", &sealed.api_secret)?,
        },
        proxy: open("proxy", &sealed.proxy)?,
    })
}

struct SealedFields {
    api_key: (String, String),
    api_secret: (String, String),
    proxy: (String, String),
}

fn seal_secrets(
    runtime: &MarketPaymentsRuntime,
    account_id: &str,
    revision: i64,
    secrets: &AccountSecrets,
) -> Result<SealedFields, AppError> {
    let seal = |field: &str, value: &str| {
        runtime
            .cipher
            .seal(value, &account_aad(account_id, revision, field))
    };
    Ok(SealedFields {
        api_key: seal("api_key", &secrets.credentials.api_key)?,
        api_secret: seal("api_secret", &secrets.credentials.api_secret)?,
        proxy: seal("proxy", &secrets.proxy)?,
    })
}

fn client_for(account_id: &str, revision: i64, proxy: &str) -> Result<BinanceClient, ApiError> {
    let mut clients = CLIENTS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(client) = clients.get(&(account_id.to_owned(), revision)) {
        return Ok(client.clone());
    }
    let client = BinanceClient::with_proxy(proxy)?;
    clients.retain(|(id, _), _| id != account_id);
    clients.insert((account_id.to_owned(), revision), client.clone());
    Ok(client)
}

fn forget_client(account_id: &str) {
    CLIENTS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .retain(|(id, _), _| id != account_id);
    BACKOFF
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(account_id);
}

fn in_backoff(account_id: &str) -> bool {
    BACKOFF
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(account_id)
        .is_some_and(|until| *until > Instant::now())
}

fn set_backoff(account_id: &str, error: &ApiError) {
    let seconds = match (error.retry_after_secs, error.code) {
        (Some(seconds), _) => seconds.clamp(1, MAX_BACKOFF_SECS),
        (None, "BINANCE_RATE_LIMITED" | "BINANCE_IP_BANNED") => RATE_LIMIT_BACKOFF_SECS,
        _ => return,
    };
    BACKOFF
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(
            account_id.to_owned(),
            Instant::now() + StdDuration::from_secs(seconds),
        );
}

/// Re-seal every account under the newest payment key. Called by the
/// Owner's secret rewrap action together with the channel revisions.
pub(super) fn rewrap_accounts_tx(
    conn: &Connection,
    runtime: &MarketPaymentsRuntime,
) -> Result<usize, AppError> {
    let accounts = {
        let mut statement = conn
            .prepare(&format!(
                "SELECT {SEALED_COLUMNS} FROM market_binance_pay_accounts WHERE key_version != ?1"
            ))
            .map_err(db_error("prepare Binance Pay rewrap"))?;
        statement
            .query_map(params![runtime.cipher.version], sealed_row)
            .map_err(db_error("query Binance Pay rewrap"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read Binance Pay rewrap"))?
    };
    let mut count = 0;
    for sealed in accounts {
        let secrets = open_secrets(runtime, &sealed)?;
        let fields = seal_secrets(runtime, &sealed.id, sealed.credential_revision, &secrets)?;
        conn.execute(
            "UPDATE market_binance_pay_accounts
             SET api_key_ciphertext = ?2, api_key_nonce = ?3, api_secret_ciphertext = ?4,
                 api_secret_nonce = ?5, proxy_ciphertext = ?6, proxy_nonce = ?7, key_version = ?8
             WHERE id = ?1 AND credential_revision = ?9",
            params![
                sealed.id,
                fields.api_key.0,
                fields.api_key.1,
                fields.api_secret.0,
                fields.api_secret.1,
                fields.proxy.0,
                fields.proxy.1,
                runtime.cipher.version,
                sealed.credential_revision
            ],
        )
        .map_err(db_error("rewrap Binance Pay account"))?;
        count += 1;
    }
    Ok(count)
}

/// Startup self-check: an account whose secrets no longer open is marked
/// failing (so it takes no new orders) and reported to the Owner.
pub(super) async fn verify_account_secrets_on_start(state: &ServerState) -> Result<(), AppError> {
    let conn = state.store.conn.lock().await;
    let accounts = {
        let mut statement = conn
            .prepare(&format!(
                "SELECT {SEALED_COLUMNS} FROM market_binance_pay_accounts WHERE archived_at IS NULL"
            ))
            .map_err(db_error("prepare Binance Pay secret check"))?;
        statement
            .query_map([], sealed_row)
            .map_err(db_error("query Binance Pay secret check"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read Binance Pay secret check"))?
    };
    for sealed in accounts {
        if open_secrets(&state.market_payments, &sealed).is_ok() {
            continue;
        }
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin unreadable Binance Pay account"))?;
        mark_unreadable_tx(&tx, &sealed.id, &now())?;
        tx.commit()
            .map_err(db_error("commit unreadable Binance Pay account"))?;
    }
    Ok(())
}

fn mark_unreadable_tx(conn: &Connection, account_id: &str, time: &str) -> Result<(), AppError> {
    let changed = conn
        .execute(
            "UPDATE market_binance_pay_accounts
             SET health = 'failing', last_error_code = 'SECRET_UNREADABLE', last_error_at = ?2,
                 poll_lease_until = NULL, updated_at = ?2
             WHERE id = ?1 AND (health != 'failing' OR last_error_code IS NOT 'SECRET_UNREADABLE')",
            params![account_id, time],
        )
        .map_err(db_error("mark Binance Pay account unreadable"))?;
    if changed == 1 {
        enqueue_owner_signal_tx(
            conn,
            "payment_secret_unreadable",
            "binance_pay_account",
            account_id,
            serde_json::json!({
                "accountId": account_id,
                "summary": "Binance Pay account secrets cannot be decrypted; re-enter its API key and proxy",
            }),
            time,
        )?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Channel

/// The single Binance Pay channel, created disabled with the first account.
fn ensure_channel_tx(
    conn: &Connection,
    runtime: &MarketPaymentsRuntime,
    time: &str,
) -> Result<String, AppError> {
    if let Some(id) = channel_id_tx(conn)? {
        return Ok(id);
    }
    let id = Uuid::new_v4().to_string();
    let merchant_id = format!("binance_pay:{id}");
    let merchant_fingerprint = hex::encode(Sha256::digest(merchant_id.as_bytes()));
    let sort_order: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM market_payment_channels",
            [],
            |row| row.get(0),
        )
        .map_err(db_error("read payment channel order"))?;
    conn.execute(
        "INSERT INTO market_payment_channels
            (id, gateway_kind, display_name, enabled, sort_order, current_revision, created_at, updated_at)
         VALUES (?1, ?2, ?3, 0, ?4, 1, ?5, ?5)",
        params![id, GATEWAY_KIND, DISPLAY_NAME, sort_order, time],
    )
    .map_err(db_error("insert Binance Pay channel"))?;
    conn.execute(
        "UPDATE market_payment_channel_settings
         SET order_mode = 'cashier', allowed_methods_json = '[]', updated_at = ?2
         WHERE channel_id = ?1",
        params![id, time],
    )
    .map_err(db_error("initialize Binance Pay channel settings"))?;
    let (api_ciphertext, api_nonce) = runtime
        .cipher
        .seal(KEY_ID, &aad(&id, 1, &merchant_fingerprint, "api"))?;
    conn.execute(
        "INSERT INTO market_payment_channel_revisions (
            channel_id, revision, merchant_id, merchant_fingerprint, api_key_id,
            api_secret_ciphertext, api_secret_nonce, webhook_secret_ciphertext,
            webhook_secret_nonce, key_version, allowed_methods_json, verified_at, created_at,
            webhook_mode
         ) VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, '', '', ?7, '[]', ?8, ?8, 'poll_only')",
        params![
            id,
            merchant_id,
            merchant_fingerprint,
            KEY_ID,
            api_ciphertext,
            api_nonce,
            runtime.cipher.version,
            time
        ],
    )
    .map_err(db_error("insert Binance Pay channel revision"))?;
    Ok(id)
}

fn channel_id_tx(conn: &Connection) -> Result<Option<String>, AppError> {
    conn.query_row(
        "SELECT id FROM market_payment_channels WHERE gateway_kind = ?1
         ORDER BY archived_at IS NOT NULL, created_at, id LIMIT 1",
        params![GATEWAY_KIND],
        |row| row.get(0),
    )
    .optional()
    .map_err(db_error("read Binance Pay channel"))
}

pub(super) fn is_binance_channel_tx(conn: &Connection, channel_id: &str) -> Result<bool, AppError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM market_payment_channels WHERE id = ?1 AND gateway_kind = ?2)",
        params![channel_id, GATEWAY_KIND],
        |row| row.get(0),
    )
    .map_err(db_error("read payment channel kind"))
}

/// DujiaoPay channel actions do not apply to the Binance Pay channel.
pub(super) fn reject_channel_tx(conn: &Connection, channel_id: &str) -> Result<(), AppError> {
    if is_binance_channel_tx(conn, channel_id)? {
        return Err(AppError::coded_conflict(
            "MARKET_BINANCE_PAY_CHANNEL_MANAGED",
            "the Binance Pay channel is managed from its own settings panel",
            serde_json::json!({ "channelId": channel_id }),
        ));
    }
    Ok(())
}

pub(super) fn is_binance_order_tx(conn: &Connection, order_id: &str) -> Result<bool, AppError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM market_binance_pay_orders WHERE order_id = ?1)",
        params![order_id],
        |row| row.get(0),
    )
    .map_err(db_error("read Binance Pay order marker"))
}

/// Gateway actions (cancel, gateway status, DujiaoPay manual credit) do not
/// apply to Binance Pay orders.
pub(super) fn reject_order_tx(conn: &Connection, order_id: &str) -> Result<(), AppError> {
    if is_binance_order_tx(conn, order_id)? {
        return Err(AppError::coded_conflict(
            "MARKET_BINANCE_PAY_ORDER_MANAGED",
            "Binance Pay orders are settled from the Binance Pay settings panel",
            serde_json::json!({ "orderId": order_id }),
        ));
    }
    Ok(())
}

/// Whether the channel has an account that can take a new order.
pub(super) fn has_assignable_account_tx(
    conn: &Connection,
    channel_id: &str,
) -> Result<bool, AppError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM market_binance_pay_accounts
         WHERE channel_id = ?1 AND archived_at IS NULL AND status = 'enabled'
           AND health != 'failing')",
        params![channel_id],
        |row| row.get(0),
    )
    .map_err(db_error("read Binance Pay accounts"))
}

// ---------------------------------------------------------------------------
// Slots

const ASSIGNABLE_ACCOUNT_SQL: &str = "SELECT a.id, a.binance_uid FROM market_binance_pay_accounts a
     WHERE a.channel_id = ?1 AND a.archived_at IS NULL AND a.status = 'enabled'
       AND a.health != 'failing'
       AND NOT EXISTS (
           SELECT 1 FROM market_binance_pay_slots s
           JOIN market_topup_orders o ON o.id = s.order_id
           WHERE s.account_id = a.id AND s.currency = ?2 AND s.amount_minor = ?3
             AND o.user_id != ?4
             AND (s.hold_until > ?5 OR o.status IN
                  ('created', 'creating', 'create_unknown', 'pending', 'verifying')))
     ORDER BY a.last_assigned_at IS NOT NULL, julianday(a.last_assigned_at), a.created_at, a.id
     LIMIT 1";

/// The least recently used account whose slot for this coin and amount is
/// free. A slot held by the same buyer's earlier order may be taken over:
/// every payment into it belongs to that buyer either way.
fn pick_account_tx(
    conn: &Connection,
    channel_id: &str,
    currency: Currency,
    amount_minor: i64,
    user_id: &str,
    time: &str,
) -> Result<Option<(String, String)>, AppError> {
    conn.query_row(
        ASSIGNABLE_ACCOUNT_SQL,
        params![channel_id, currency.code(), amount_minor, user_id, time],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .map_err(db_error("pick Binance Pay account"))
}

fn available_currencies_tx(
    conn: &Connection,
    channel_id: &str,
    amount_minor: i64,
    user_id: &str,
    time: &str,
) -> Result<Vec<&'static str>, AppError> {
    let mut available = Vec::new();
    for currency in Currency::ALL {
        if pick_account_tx(conn, channel_id, currency, amount_minor, user_id, time)?.is_some() {
            available.push(currency.code());
        }
    }
    Ok(available)
}

// ---------------------------------------------------------------------------
// Buyer views

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CashierDetails {
    currency: String,
    amount: String,
    amount_minor: i64,
    receiver_uid: Option<String>,
    receive_link: Option<String>,
    receive_email: Option<String>,
    pay_until: String,
    grace_until: String,
    claimed_transfer_id: Option<String>,
    /// `none`, `submitted`, `matched` or `review`.
    claim_state: &'static str,
    server_time: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CashierView {
    order: TopupView,
    binance: CashierDetails,
}

fn cashier_view_tx(
    conn: &Connection,
    order_id: &str,
    user_id: &str,
) -> Result<CashierView, AppError> {
    let order = read_topup(conn, order_id, user_id)?;
    let row = conn
        .query_row(
            "SELECT b.currency, b.amount_minor, b.receiver_uid, a.receive_link, a.receive_email,
                    b.pay_until, b.grace_until, b.claimed_transfer_id, b.matched_transfer_id,
                    EXISTS(SELECT 1 FROM market_binance_pay_transfers t
                           WHERE t.order_id = b.order_id AND t.status = 'review')
             FROM market_binance_pay_orders b
             JOIN market_binance_pay_accounts a ON a.id = b.account_id
             WHERE b.order_id = ?1",
            params![order_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, Option<String>>(8)?,
                    row.get::<_, bool>(9)?,
                ))
            },
        )
        .optional()
        .map_err(db_error("read Binance Pay order"))?
        .ok_or_else(|| AppError::NotFound("Binance Pay order not found".into()))?;
    let (
        currency,
        amount_minor,
        receiver_uid,
        receive_link,
        receive_email,
        pay_until,
        grace_until,
        claimed,
        matched,
        in_review,
    ) = row;
    let claim_state = if matched.is_some() || order.status == "credited" {
        "matched"
    } else if in_review || order.status == "review_required" {
        "review"
    } else if claimed.is_some() {
        "submitted"
    } else {
        "none"
    };
    // The receiver is shown only while the buyer may still pay.
    let payable = order.buyer_view.can_pay;
    Ok(CashierView {
        binance: CashierDetails {
            currency,
            amount: whole_amount(amount_minor),
            amount_minor,
            receiver_uid: payable.then_some(receiver_uid),
            receive_link: receive_link.filter(|_| payable),
            receive_email: receive_email.filter(|_| payable),
            pay_until,
            grace_until,
            claimed_transfer_id: claimed,
            claim_state,
            server_time: now(),
        },
        order,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AvailabilityQuery {
    channel_id: String,
    amount_minor: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CurrencyAvailability {
    currency: &'static str,
    available: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AvailabilityView {
    whole_amount: bool,
    currencies: Vec<CurrencyAvailability>,
}

async fn availability(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(query): Query<AvailabilityQuery>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = require_session(&state, &headers).await?;
    let conn = state.store.conn.lock().await;
    if !is_binance_channel_tx(&conn, &query.channel_id)? {
        return Err(AppError::NotFound("Binance Pay channel not found".into()));
    }
    let whole = query.amount_minor > 0 && query.amount_minor % 100 == 0;
    let available = if whole {
        available_currencies_tx(
            &conn,
            &query.channel_id,
            query.amount_minor,
            &session.user_id,
            &now(),
        )?
    } else {
        Vec::new()
    };
    Ok((
        no_store(),
        Json(AvailabilityView {
            whole_amount: whole,
            currencies: Currency::ALL
                .iter()
                .map(|currency| CurrencyAvailability {
                    currency: currency.code(),
                    available: available.contains(&currency.code()),
                })
                .collect(),
        }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateOrderRequest {
    channel_id: String,
    amount_minor: i64,
    quote_id: String,
    currency: String,
}

fn idempotency_key(headers: &HeaderMap) -> Result<String, AppError> {
    headers
        .get("Idempotency-Key")
        .and_then(|value| value.to_str().ok())
        .filter(|value| {
            value.len() >= 8
                && value.len() <= 128
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
        .map(str::to_owned)
        .ok_or_else(|| AppError::BadRequest("valid Idempotency-Key required".into()))
}

/// Create a Binance Pay order. Every gate of the DujiaoPay `create_topup`
/// applies in the same order; there is no gateway call, so the whole order
/// (slot included) is created in one transaction.
async fn create_order(
    State(state): State<ServerState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(input): Json<CreateOrderRequest>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = crate::market_finance_auth::write_session(&state, &headers).await?;
    let client_ip = crate::client_meta::extract_client_metadata(&headers, peer)
        .ip
        .and_then(|value| value.parse::<IpAddr>().ok())
        .unwrap_or_else(|| peer.ip());
    let owner = crate::api::is_finance_owner(&state.config, &session.email);
    let idem = idempotency_key(&headers)?;
    let currency = Currency::parse(&input.currency)
        .ok_or_else(|| AppError::BadRequest("currency must be USDT or USDC".into()))?;
    if !(MIN_TOPUP_MINOR..=MAX_TOPUP_MINOR).contains(&input.amount_minor) {
        return Err(topup_bounds::out_of_fixed_range(input.amount_minor));
    }
    if input.amount_minor % 100 != 0 {
        return Err(invalid(
            "MARKET_BINANCE_PAY_WHOLE_AMOUNT",
            "Binance Pay accepts whole dollar amounts only",
        ));
    }
    let conn = state.store.conn.lock().await;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error("begin Binance Pay order"))?;
    let time_at = Utc::now();
    let time = time_at.to_rfc3339();
    crate::market_finance_auth::require_live_session_tx(&tx, &session, &time)?;
    if !is_binance_channel_tx(&tx, &input.channel_id)? {
        return Err(AppError::BadRequest("payment channel unavailable".into()));
    }
    let quote = quotes::read_quote_tx(&tx, &session.user_id, &input.quote_id)?;
    if quote.channel_id != input.channel_id
        || quote.pay_minor != input.amount_minor
        || quote.token_id.is_some()
    {
        return Err(quotes::stale_quote());
    }
    let request_fingerprint = format!(
        "{}:{}:{}:{}:{}:{}:{}",
        input.channel_id,
        quote.credit_minor,
        quote.fee_minor,
        quote.policy_version,
        quote.channel_revision,
        quote.channel_settings_version,
        currency.token_id()
    );
    let prior = tx
        .query_row(
            "SELECT id, request_fingerprint, merchant_order_id, channel_revision
             FROM market_topup_orders WHERE user_id = ?1 AND (idempotency_key = ?2 OR quote_id = ?3)
             ORDER BY CASE WHEN idempotency_key = ?2 THEN 0 ELSE 1 END LIMIT 1",
            params![session.user_id, idem, quote.id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()
        .map_err(db_error("read prior top-up"))?;
    let replay = prior.is_some();
    let prior = if prior.is_some() {
        prior
    } else {
        active_matching_topup_tx(&tx, &session.user_id, &request_fingerprint)?
    };
    if let Some((id, fingerprint, _, _)) = prior {
        if fingerprint != request_fingerprint || !is_binance_order_tx(&tx, &id)? {
            return Err(AppError::Conflict("top-up idempotency conflict".into()));
        }
        let mut view = cashier_view_tx(&tx, &id, &session.user_id)?;
        view.order.reused = !replay;
        tx.commit().map_err(db_error("commit Binance Pay replay"))?;
        return Ok((no_store(), Json(view)));
    }
    let (mode, cutover_approved): (String, bool) = tx
        .query_row(
            "SELECT mode, cutover_approved_at IS NOT NULL
             FROM market_finance_control WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_error("read market finance mode"))?;
    if mode == "enabled" && (!MARKET_WALLET_CUTOVER_IMPLEMENTED || !cutover_approved) {
        return Err(AppError::ServiceUnavailable(
            "platform wallet cutover has not been approved".into(),
        ));
    }
    if !user_topup_allowed(&mode, owner, cutover_approved) {
        return Err(AppError::ServiceUnavailable(
            "platform wallet top-up is not enabled".into(),
        ));
    }
    crate::market_reconcile::ensure_finance_scopes_safe_tx(
        &tx,
        &[crate::market_reconcile::FinanceScope::User(
            &session.user_id,
        )],
    )?;
    require_new_topups_open_tx(&tx)?;
    let channel = topup_channel_tx(&tx, &input.channel_id, owner)?;
    quotes::validate_current_tx(&tx, &quote, &channel, &time)?;
    quotes::validate_method(&channel, None)?;
    ensure_pending_topup_capacity_tx(&tx, &session.user_id)?;
    let recent: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM market_topup_orders WHERE user_id = ?1 AND created_at >= ?2",
            params![
                session.user_id,
                (time_at - chrono::Duration::hours(1)).to_rfc3339()
            ],
            |row| row.get(0),
        )
        .map_err(db_error("count recent top-ups"))?;
    if recent >= MAX_TOPUPS_PER_HOUR {
        return Err(AppError::TooManyRequests(
            "top-up rate limit reached".into(),
        ));
    }
    let Some((account_id, receiver_uid)) = pick_account_tx(
        &tx,
        &input.channel_id,
        currency,
        input.amount_minor,
        &session.user_id,
        &time,
    )?
    else {
        if !has_assignable_account_tx(&tx, &input.channel_id)? {
            return Err(AppError::Coded {
                status: StatusCode::SERVICE_UNAVAILABLE,
                code: "MARKET_BINANCE_PAY_UNAVAILABLE",
                message: "Binance Pay has no receiving account available".into(),
                details: serde_json::json!({}),
            });
        }
        let available = available_currencies_tx(
            &tx,
            &input.channel_id,
            input.amount_minor,
            &session.user_id,
            &time,
        )?;
        return Err(AppError::coded_conflict(
            "MARKET_BINANCE_PAY_SLOT_BUSY",
            "another buyer is paying this exact amount; try the other coin or another amount",
            serde_json::json!({
                "currency": currency.code(),
                "availableCurrencies": available,
            }),
        ));
    };
    if !state.market_payments.allow_topup_ip(client_ip) {
        return Err(AppError::TooManyRequests(
            "top-up IP rate limit reached".into(),
        ));
    }
    crate::market_risk::require_topup_admission_tx(
        &tx,
        &session.user_id,
        &input.channel_id,
        quote.pay_minor,
        &time,
    )?;
    supersede_payable_topups_tx(&tx, &session.user_id, &time)?;
    let merchant_fingerprint: String = tx
        .query_row(
            "SELECT merchant_fingerprint FROM market_payment_channel_revisions
             WHERE channel_id = ?1 AND revision = ?2",
            params![input.channel_id, channel.revision],
            |row| row.get(0),
        )
        .map_err(db_error("read Binance Pay channel revision"))?;
    let id = Uuid::new_v4().to_string();
    let merchant_order_id = format!("binance-{}", Uuid::new_v4().simple());
    let pay_until = (time_at + chrono::Duration::minutes(PAY_WINDOW_MINUTES)).to_rfc3339();
    let grace_until =
        (time_at + chrono::Duration::minutes(PAY_WINDOW_MINUTES + GRACE_MINUTES)).to_rfc3339();
    tx.execute(
        "INSERT INTO market_topup_orders (
            id, user_id, channel_id, channel_revision, merchant_fingerprint,
            merchant_order_id, idempotency_key, request_fingerprint, amount_minor,
            status, created_at, updated_at, next_reconcile_at, auto_close_at, expires_at,
            gateway_expires_at, create_request_body, order_mode, gateway_token_id, gateway_chain,
            payable_amount, credit_amount_minor, platform_fee_minor, platform_fee_rate_bps,
            wallet_policy_version, gateway_cost_minor, quote_id
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending', ?10, ?10, NULL, ?11, ?11,
                   ?11, NULL, 'cashier', ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)",
        params![
            id,
            session.user_id,
            input.channel_id,
            channel.revision,
            merchant_fingerprint,
            merchant_order_id,
            idem,
            request_fingerprint,
            quote.pay_minor,
            time,
            pay_until,
            currency.token_id(),
            CHAIN,
            whole_amount(quote.pay_minor),
            quote.credit_minor,
            quote.fee_minor,
            quote.fee_bps,
            quote.policy_version,
            quote.gateway_cost_minor,
            quote.id
        ],
    )
    .map_err(db_error("insert Binance Pay top-up"))?;
    tx.execute(
        "INSERT INTO market_binance_pay_orders (
            order_id, account_id, currency, amount_minor, receiver_uid, pay_until,
            grace_until, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            id,
            account_id,
            currency.code(),
            quote.pay_minor,
            receiver_uid,
            pay_until,
            grace_until,
            time
        ],
    )
    .map_err(db_error("insert Binance Pay order"))?;
    tx.execute(
        "DELETE FROM market_binance_pay_slots
         WHERE account_id = ?1 AND currency = ?2 AND amount_minor = ?3",
        params![account_id, currency.code(), quote.pay_minor],
    )
    .map_err(db_error("release stale Binance Pay slot"))?;
    tx.execute(
        "INSERT INTO market_binance_pay_slots
            (account_id, currency, amount_minor, order_id, hold_until, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            account_id,
            currency.code(),
            quote.pay_minor,
            id,
            grace_until,
            time
        ],
    )
    .map_err(db_error("hold Binance Pay slot"))?;
    tx.execute(
        "UPDATE market_binance_pay_accounts SET last_assigned_at = ?2 WHERE id = ?1",
        params![account_id, time],
    )
    .map_err(db_error("rotate Binance Pay account"))?;
    audit_tx(
        &tx,
        &session.user_id,
        "topup_binance_created",
        "topup",
        &id,
        None,
        &time,
    )?;
    let view = cashier_view_tx(&tx, &id, &session.user_id)?;
    tx.commit().map_err(db_error("commit Binance Pay order"))?;
    wake();
    Ok((no_store(), Json(view)))
}

async fn get_order(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(order_id): Path<String>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = require_session(&state, &headers).await?;
    let conn = state.store.conn.lock().await;
    let view = cashier_view_tx(&conn, &order_id, &session.user_id)?;
    Ok((no_store(), Json(view)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClaimRequest {
    transfer_id: String,
}

/// The buyer pastes the Binance Pay order ID ("订单号") of their transfer.
/// It is set once per order and is only a hint: the transfer must still
/// appear in the receiving account's history and pass every check.
async fn claim_order(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(order_id): Path<String>,
    Json(input): Json<ClaimRequest>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = crate::market_finance_auth::write_session(&state, &headers).await?;
    let transfer_id = binance_id(&input.transfer_id).ok_or_else(|| {
        invalid(
            "MARKET_BINANCE_PAY_TRANSFER_ID_INVALID",
            "paste the 8-20 digit Binance Pay order ID",
        )
    })?;
    let conn = state.store.conn.lock().await;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error("begin Binance Pay claim"))?;
    let time_at = Utc::now();
    let time = time_at.to_rfc3339();
    crate::market_finance_auth::require_live_session_tx(&tx, &session, &time)?;
    let (account_id, status, created_at, claimed): (String, String, String, Option<String>) = tx
        .query_row(
            "SELECT b.account_id, o.status, o.created_at, b.claimed_transfer_id
             FROM market_binance_pay_orders b
             JOIN market_topup_orders o ON o.id = b.order_id
             WHERE b.order_id = ?1 AND o.user_id = ?2",
            params![order_id, session.user_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(db_error("read Binance Pay order for claim"))?
        .ok_or_else(|| AppError::NotFound("Binance Pay order not found".into()))?;
    if status == "credited" {
        return Err(AppError::Conflict("top-up is already credited".into()));
    }
    if parse_time(&created_at)
        .is_none_or(|created| time_at - created > chrono::Duration::hours(CLAIM_MAX_AGE_HOURS))
    {
        return Err(AppError::Conflict("this top-up is too old to claim".into()));
    }
    match claimed.as_deref() {
        Some(existing) if existing == transfer_id => {}
        Some(_) => {
            return Err(AppError::coded_conflict(
                "MARKET_BINANCE_PAY_CLAIM_EXISTS",
                "a Binance Pay order ID was already submitted for this top-up",
                serde_json::json!({}),
            ));
        }
        None => {
            let taken: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM market_binance_pay_orders
                     WHERE account_id = ?1 AND claimed_transfer_id = ?2 AND order_id != ?3)
                     OR EXISTS(SELECT 1 FROM market_binance_pay_transfers
                     WHERE account_id = ?1 AND binance_order_id = ?2 AND status = 'matched')",
                    params![account_id, transfer_id, order_id],
                    |row| row.get(0),
                )
                .map_err(db_error("check Binance Pay claim"))?;
            if taken {
                return Err(AppError::coded_conflict(
                    "MARKET_BINANCE_PAY_CLAIM_TAKEN",
                    "this Binance Pay order ID was already used",
                    serde_json::json!({}),
                ));
            }
            tx.execute(
                "UPDATE market_binance_pay_orders SET claimed_transfer_id = ?2, claimed_at = ?3
                 WHERE order_id = ?1 AND claimed_transfer_id IS NULL",
                params![order_id, transfer_id, time],
            )
            .map_err(db_error("record Binance Pay claim"))?;
            audit_tx(
                &tx,
                &session.user_id,
                "topup_binance_claimed",
                "topup",
                &order_id,
                None,
                &time,
            )?;
        }
    }
    // A transfer the poller already saw but could not place is matched now.
    let seen: Option<String> = tx
        .query_row(
            "SELECT status FROM market_binance_pay_transfers
             WHERE account_id = ?1 AND binance_order_id = ?2",
            params![account_id, transfer_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error("read claimed Binance Pay transfer"))?;
    if seen.as_deref() == Some("unmatched") {
        evaluate_in_savepoint_tx(&tx, &account_id, &transfer_id)?;
    }
    let view = cashier_view_tx(&tx, &order_id, &session.user_id)?;
    tx.commit().map_err(db_error("commit Binance Pay claim"))?;
    wake();
    Ok((no_store(), Json(view)))
}

// ---------------------------------------------------------------------------
// Transfer matching and crediting

struct TransferRow {
    account_id: String,
    key: String,
    order_type: String,
    currency: String,
    amount_text: String,
    amount_minor: Option<i64>,
    time_ms: i64,
    payer_fingerprint: Option<String>,
    status: String,
    review_reason: Option<String>,
}

fn read_transfer_tx(
    conn: &Connection,
    account_id: &str,
    key: &str,
) -> Result<TransferRow, AppError> {
    conn.query_row(
        "SELECT account_id, binance_order_id, order_type, currency, amount_text, amount_minor,
                transaction_time_ms, payer_fingerprint, status, review_reason
         FROM market_binance_pay_transfers WHERE account_id = ?1 AND binance_order_id = ?2",
        params![account_id, key],
        |row| {
            Ok(TransferRow {
                account_id: row.get(0)?,
                key: row.get(1)?,
                order_type: row.get(2)?,
                currency: row.get(3)?,
                amount_text: row.get(4)?,
                amount_minor: row.get(5)?,
                time_ms: row.get(6)?,
                payer_fingerprint: row.get(7)?,
                status: row.get(8)?,
                review_reason: row.get(9)?,
            })
        },
    )
    .optional()
    .map_err(db_error("read Binance Pay transfer"))?
    .ok_or_else(|| AppError::NotFound("Binance Pay transfer not found".into()))
}

fn set_transfer_tx(
    conn: &Connection,
    transfer: &TransferRow,
    status: &str,
    order_id: Option<&str>,
    reason: Option<&str>,
    time: &str,
) -> Result<(), AppError> {
    conn.execute(
        "UPDATE market_binance_pay_transfers
         SET status = ?3, order_id = COALESCE(?4, order_id), review_reason = ?5, updated_at = ?6
         WHERE account_id = ?1 AND binance_order_id = ?2",
        params![
            transfer.account_id,
            transfer.key,
            status,
            order_id,
            reason,
            time
        ],
    )
    .map_err(db_error("update Binance Pay transfer"))?;
    Ok(())
}

struct OrderFacts {
    order_id: String,
    user_id: String,
    channel_id: String,
    status: String,
    amount_minor: i64,
    merchant_fingerprint: String,
    created_ms: i64,
    grace_ms: i64,
    currency: String,
    matched_transfer_id: Option<String>,
    receiver_uid: String,
}

fn order_facts_tx(conn: &Connection, order_id: &str) -> Result<OrderFacts, AppError> {
    let row = conn
        .query_row(
            "SELECT o.id, o.user_id, o.channel_id, o.status, o.amount_minor,
                    o.merchant_fingerprint, o.created_at, b.grace_until, b.currency,
                    b.matched_transfer_id, b.receiver_uid
             FROM market_topup_orders o
             JOIN market_binance_pay_orders b ON b.order_id = o.id
             WHERE o.id = ?1",
            params![order_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, Option<String>>(9)?,
                    row.get::<_, String>(10)?,
                ))
            },
        )
        .optional()
        .map_err(db_error("read Binance Pay order facts"))?
        .ok_or_else(|| AppError::NotFound("Binance Pay order not found".into()))?;
    let created_ms =
        time_ms(&row.6).ok_or_else(|| AppError::Internal("stored top-up time invalid".into()))?;
    let grace_ms =
        time_ms(&row.7).ok_or_else(|| AppError::Internal("stored grace time invalid".into()))?;
    Ok(OrderFacts {
        order_id: row.0,
        user_id: row.1,
        channel_id: row.2,
        status: row.3,
        amount_minor: row.4,
        merchant_fingerprint: row.5,
        created_ms,
        grace_ms,
        currency: row.8,
        matched_transfer_id: row.9,
        receiver_uid: row.10,
    })
}

fn in_window(order: &OrderFacts, time_ms: i64) -> bool {
    time_ms >= order.created_ms - MATCH_SKEW_MS && time_ms < order.grace_ms
}

/// The order a transfer belongs to, if any: an explicit buyer claim first,
/// then the order holding the matching slot when it was paid, then the one
/// open order of the account whose window contains the payment (a wrong
/// amount or coin; this goes to review).
fn candidate_order_tx(
    conn: &Connection,
    transfer: &TransferRow,
) -> Result<Option<OrderFacts>, AppError> {
    let claimed: Option<String> = conn
        .query_row(
            "SELECT order_id FROM market_binance_pay_orders
             WHERE account_id = ?1 AND claimed_transfer_id = ?2
             ORDER BY created_at DESC LIMIT 1",
            params![transfer.account_id, transfer.key],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error("read claimed Binance Pay order"))?;
    if let Some(order_id) = claimed {
        return order_facts_tx(conn, &order_id).map(Some);
    }
    if let Some(amount_minor) = transfer.amount_minor {
        let ids = {
            let mut statement = conn
                .prepare(
                    "SELECT order_id FROM market_binance_pay_orders
                     WHERE account_id = ?1 AND currency = ?2 AND amount_minor = ?3
                     ORDER BY created_at DESC, order_id DESC LIMIT ?4",
                )
                .map_err(db_error("prepare Binance Pay candidates"))?;
            statement
                .query_map(
                    params![
                        transfer.account_id,
                        transfer.currency,
                        amount_minor,
                        WINDOW_CANDIDATES
                    ],
                    |row| row.get::<_, String>(0),
                )
                .map_err(db_error("query Binance Pay candidates"))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error("read Binance Pay candidates"))?
        };
        let mut fallback = None;
        for id in ids {
            let order = order_facts_tx(conn, &id)?;
            if !in_window(&order, transfer.time_ms) {
                continue;
            }
            // Newest first: an order created after the payment (within the
            // clock skew) only wins when no earlier order covers it.
            if transfer.time_ms >= order.created_ms {
                return Ok(Some(order));
            }
            if fallback.is_none() {
                fallback = Some(order);
            }
        }
        if fallback.is_some() {
            return Ok(fallback);
        }
    }
    let open = {
        let mut statement = conn
            .prepare(
                "SELECT b.order_id FROM market_binance_pay_orders b
                 JOIN market_topup_orders o ON o.id = b.order_id
                 WHERE b.account_id = ?1 AND o.status IN ('pending', 'verifying')",
            )
            .map_err(db_error("prepare open Binance Pay orders"))?;
        statement
            .query_map(params![transfer.account_id], |row| row.get::<_, String>(0))
            .map_err(db_error("query open Binance Pay orders"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read open Binance Pay orders"))?
    };
    let mut covering = Vec::new();
    for id in open {
        let order = order_facts_tx(conn, &id)?;
        if in_window(&order, transfer.time_ms) {
            covering.push(order);
        }
    }
    Ok((covering.len() == 1).then(|| covering.remove(0)))
}

fn signal_transfer_tx(
    conn: &Connection,
    kind: &str,
    transfer: &TransferRow,
    summary: String,
    time: &str,
) -> Result<(), AppError> {
    enqueue_owner_signal_tx(
        conn,
        kind,
        "binance_pay_transfer",
        &format!("{}:{}", transfer.account_id, transfer.key),
        serde_json::json!({
            "accountId": transfer.account_id,
            "transferId": transfer.key,
            "currency": transfer.currency,
            "amount": transfer.amount_text,
            "summary": summary,
        }),
        time,
    )
}

/// Hold the order for the Owner and link the transfer to it.
fn review_order_tx(
    conn: &Connection,
    order: &OrderFacts,
    transfer: &TransferRow,
    reason: &str,
    time: &str,
) -> Result<(), AppError> {
    hold_topup_verification_failure_tx(conn, &order.order_id, reason, time)?;
    set_transfer_tx(
        conn,
        transfer,
        "review",
        Some(&order.order_id),
        Some(reason),
        time,
    )?;
    finish_buyer_recheck_tx(conn, &order.order_id, Some("review_required"))?;
    notify_topup_tx(conn, &order.order_id, "topup_review_required", time)?;
    enqueue_owner_signal_tx(
        conn,
        "topup_review_stale",
        "topup",
        &order.order_id,
        serde_json::json!({
            "orderId": order.order_id,
            "transferId": transfer.key,
            "reason": reason,
            "summary": format!(
                "Binance Pay transfer {} ({} {}) needs review: {reason}",
                transfer.key, transfer.amount_text, transfer.currency
            ),
        }),
        time,
    )
}

/// Decide what one recorded transfer means. Runs for a newly seen transfer,
/// for an unmatched transfer a buyer then claims, and again for a transfer
/// held by a risk limit.
fn evaluate_transfer_tx(conn: &Connection, account_id: &str, key: &str) -> Result<(), AppError> {
    let transfer = read_transfer_tx(conn, account_id, key)?;
    let retryable = transfer.status == "unmatched"
        || (transfer.status == "review"
            && transfer
                .review_reason
                .as_deref()
                .is_some_and(|reason| RISK_REASONS.contains(&reason)));
    if !retryable {
        return Ok(());
    }
    let time_at = Utc::now();
    let time = time_at.to_rfc3339();
    let Some(order) = candidate_order_tx(conn, &transfer)? else {
        if transfer.status == "unmatched" {
            conn.execute(
                "UPDATE market_binance_pay_transfers SET updated_at = ?3
                 WHERE account_id = ?1 AND binance_order_id = ?2",
                params![transfer.account_id, transfer.key, time],
            )
            .map_err(db_error("touch Binance Pay transfer"))?;
        }
        return Ok(());
    };
    if order.status == "credited"
        || order
            .matched_transfer_id
            .as_deref()
            .is_some_and(|matched| matched != transfer.key)
    {
        set_transfer_tx(
            conn,
            &transfer,
            "review",
            Some(&order.order_id),
            Some("binance_duplicate_payment"),
            &time,
        )?;
        return signal_transfer_tx(
            conn,
            "gateway_orphan_paid_order",
            &transfer,
            format!(
                "Binance Pay transfer {} ({} {}) paid an already credited top-up; refund it off-platform or ignore it",
                transfer.key, transfer.amount_text, transfer.currency
            ),
            &time,
        );
    }
    let payer_conflict = match transfer.payer_fingerprint.as_deref() {
        Some(fingerprint) => conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM market_binance_pay_payers
                 WHERE payer_fingerprint = ?1 AND user_id != ?2)",
                params![fingerprint, order.user_id],
                |row| row.get::<_, bool>(0),
            )
            .map_err(db_error("read Binance Pay payer"))?,
        None => false,
    };
    let failure = if transfer.order_type != "C2C" {
        Some("binance_order_type")
    } else if transfer.currency != order.currency {
        Some("binance_currency_mismatch")
    } else if transfer.amount_minor != Some(order.amount_minor) {
        Some("binance_amount_mismatch")
    } else if !in_window(&order, transfer.time_ms)
        || transfer.time_ms > time_at.timestamp_millis() + FUTURE_TOLERANCE_MS
    {
        Some("binance_outside_window")
    } else if payer_conflict {
        Some("binance_payer_conflict")
    } else {
        None
    };
    if let Some(reason) = failure {
        return review_order_tx(conn, &order, &transfer, reason, &time);
    }
    credit_transfer_tx(conn, &order, &transfer, &time)
}

fn receipt_fingerprint(order: &OrderFacts, transfer: &TransferRow) -> String {
    hex::encode(Sha256::digest(
        format!(
            "{}:{CHAIN}:{}:{}",
            order.merchant_fingerprint, order.receiver_uid, transfer.key
        )
        .as_bytes(),
    ))
}

fn token_for(currency: &str) -> Result<&'static str, AppError> {
    Currency::parse(currency)
        .map(Currency::token_id)
        .ok_or_else(|| AppError::Internal("stored Binance Pay currency invalid".into()))
}

fn credit_transfer_tx(
    conn: &Connection,
    order: &OrderFacts,
    transfer: &TransferRow,
    time: &str,
) -> Result<(), AppError> {
    if let Some(reason) = crate::market_risk::settlement_review_tx(
        conn,
        &order.order_id,
        &order.channel_id,
        order.amount_minor,
        time,
    )? {
        hold_topup_verification_failure_tx(conn, &order.order_id, reason, time)?;
        set_transfer_tx(
            conn,
            transfer,
            "review",
            Some(&order.order_id),
            Some(reason),
            time,
        )?;
        return Ok(());
    }
    resolve_compatible_paid_holds_tx(conn, &order.order_id, time)?;
    if topup_has_manual_hold_tx(conn, &order.order_id)? {
        set_transfer_tx(
            conn,
            transfer,
            "review",
            Some(&order.order_id),
            Some("binance_order_in_review"),
            time,
        )?;
        return Ok(());
    }
    let receipt = receipt_fingerprint(order, transfer);
    let reused: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM market_topup_receipts WHERE receipt_fingerprint = ?1)",
            params![receipt],
            |row| row.get(0),
        )
        .map_err(db_error("check Binance Pay receipt reuse"))?;
    if reused {
        set_transfer_tx(
            conn,
            transfer,
            "review",
            Some(&order.order_id),
            Some("binance_duplicate_payment"),
            time,
        )?;
        return Ok(());
    }
    conn.execute(
        "INSERT INTO market_topup_receipts (
            order_id, chain, token_id, tx_id, settled_amount, confirmations,
            receipt_fingerprint, observed_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7)",
        params![
            order.order_id,
            CHAIN,
            token_for(&order.currency)?,
            transfer.key,
            transfer.amount_text,
            receipt,
            time
        ],
    )
    .map_err(db_error("record Binance Pay receipt"))?;
    let journal = credit_verified_topup_tx(
        conn,
        &order.user_id,
        &order.order_id,
        order.amount_minor,
        &receipt,
        time,
    )?;
    if !journal.inserted {
        return Err(AppError::Internal(
            "top-up journal exists without credited order".into(),
        ));
    }
    let paid_at = ms_to_rfc3339(transfer.time_ms).unwrap_or_else(|| time.to_owned());
    let changed = conn
        .execute(
            "UPDATE market_topup_orders
             SET status = 'credited', gateway_order_id = ?2, credited_journal_id = ?3,
                 paid_at = ?4, updated_at = ?5, next_reconcile_at = NULL,
                 reconcile_hint_pending = 0
             WHERE id = ?1 AND status != 'credited'",
            params![order.order_id, transfer.key, journal.id, paid_at, time],
        )
        .map_err(db_error("mark Binance Pay top-up credited"))?;
    if changed != 1 {
        return Err(AppError::Conflict("top-up changed while crediting".into()));
    }
    settle_matched_tx(conn, order, transfer, time)?;
    finish_buyer_recheck_tx(conn, &order.order_id, Some("credited"))?;
    notify_topup_tx(conn, &order.order_id, "topup_credited", time)?;
    Ok(())
}

/// Bookkeeping shared by automatic and Owner credits: link the transfer,
/// bind the payer to the buyer and keep the slot cool for a while so a
/// duplicate payment is not taken as the next buyer's.
fn settle_matched_tx(
    conn: &Connection,
    order: &OrderFacts,
    transfer: &TransferRow,
    time: &str,
) -> Result<(), AppError> {
    conn.execute(
        "UPDATE market_binance_pay_orders SET matched_transfer_id = ?2 WHERE order_id = ?1",
        params![order.order_id, transfer.key],
    )
    .map_err(db_error("link Binance Pay transfer"))?;
    set_transfer_tx(conn, transfer, "matched", Some(&order.order_id), None, time)?;
    if let Some(fingerprint) = transfer.payer_fingerprint.as_deref() {
        conn.execute(
            "INSERT INTO market_binance_pay_payers
                (payer_fingerprint, user_id, first_order_id, created_at, last_seen_at)
             VALUES (?1, ?2, ?3, ?4, ?4)
             ON CONFLICT(payer_fingerprint) DO UPDATE SET last_seen_at = excluded.last_seen_at
             WHERE market_binance_pay_payers.user_id = excluded.user_id",
            params![fingerprint, order.user_id, order.order_id, time],
        )
        .map_err(db_error("record Binance Pay payer"))?;
    }
    let cool_until = (Utc::now() + chrono::Duration::seconds(SLOT_COOLDOWN_SECS)).to_rfc3339();
    conn.execute(
        "UPDATE market_binance_pay_slots SET hold_until = MAX(hold_until, ?2) WHERE order_id = ?1",
        params![order.order_id, cool_until],
    )
    .map_err(db_error("cool Binance Pay slot"))?;
    Ok(())
}

/// Evaluate one transfer in a savepoint. A failure rolls back only that
/// transfer, which is then parked for the Owner.
fn evaluate_in_savepoint_tx(
    conn: &Connection,
    account_id: &str,
    key: &str,
) -> Result<(), AppError> {
    conn.execute_batch("SAVEPOINT binance_transfer")
        .map_err(db_error("open Binance Pay savepoint"))?;
    match evaluate_transfer_tx(conn, account_id, key) {
        Ok(()) => conn
            .execute_batch("RELEASE binance_transfer")
            .map_err(db_error("release Binance Pay savepoint")),
        Err(error) => {
            conn.execute_batch("ROLLBACK TO binance_transfer; RELEASE binance_transfer")
                .map_err(db_error("roll back Binance Pay savepoint"))?;
            tracing::warn!(account_id, transfer = key, error = %error, "Binance Pay transfer evaluation failed");
            let time = now();
            let transfer = read_transfer_tx(conn, account_id, key)?;
            set_transfer_tx(
                conn,
                &transfer,
                "review",
                None,
                Some("binance_processing_error"),
                &time,
            )?;
            signal_transfer_tx(
                conn,
                "topup_reconcile_failing",
                &transfer,
                format!(
                    "Binance Pay transfer {} ({} {}) could not be processed automatically",
                    transfer.key, transfer.amount_text, transfer.currency
                ),
                &time,
            )
        }
    }
}

/// Record one fetched transaction. Returns the key when it is new and
/// should be evaluated.
fn record_transaction_tx(
    conn: &Connection,
    runtime: &MarketPaymentsRuntime,
    account_id: &str,
    transaction: &PayTransaction,
    time: &str,
) -> Result<Option<String>, AppError> {
    let key = transaction.key();
    let currency = transaction.currency.trim().to_ascii_uppercase();
    let units = parse_decimal_units(&transaction.amount, 100_000_000);
    if units.as_ref().is_ok_and(|units| *units <= 0) {
        return Ok(None);
    }
    let amount_minor = units
        .as_ref()
        .ok()
        .filter(|units| *units % 1_000_000 == 0)
        .map(|units| units / 1_000_000);
    let payer_fingerprint = transaction
        .payer_uid()
        .and_then(|uid| payer_tags(runtime, &uid).into_iter().next());
    let (status, reason) = if units.is_err() {
        ("review", Some("binance_amount_invalid"))
    } else {
        ("unmatched", None)
    };
    let inserted = conn
        .execute(
            "INSERT OR IGNORE INTO market_binance_pay_transfers (
                account_id, binance_order_id, transaction_id, order_type, currency, amount_text,
                amount_minor, transaction_time_ms, payer_fingerprint, status, review_reason,
                first_seen_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
            params![
                account_id,
                key,
                transaction.transaction_id.trim(),
                transaction.order_type.trim(),
                currency,
                transaction.amount.trim(),
                amount_minor,
                transaction.transaction_time,
                payer_fingerprint,
                status,
                reason,
                time
            ],
        )
        .map_err(db_error("record Binance Pay transfer"))?;
    if inserted == 0 {
        return Ok(None);
    }
    if units.is_err() {
        let transfer = read_transfer_tx(conn, account_id, &key)?;
        signal_transfer_tx(
            conn,
            "gateway_orphan_paid_order",
            &transfer,
            format!(
                "Binance Pay transfer {key} has an unreadable amount {}",
                transaction.amount.trim()
            ),
            time,
        )?;
        return Ok(None);
    }
    Ok(Some(key))
}

/// After evaluation, a transfer still without an order is an orphan.
fn report_orphan_tx(
    conn: &Connection,
    account_id: &str,
    key: &str,
    time: &str,
) -> Result<(), AppError> {
    let transfer = read_transfer_tx(conn, account_id, key)?;
    let linked: Option<String> = conn
        .query_row(
            "SELECT order_id FROM market_binance_pay_transfers
             WHERE account_id = ?1 AND binance_order_id = ?2",
            params![account_id, key],
            |row| row.get(0),
        )
        .map_err(db_error("read Binance Pay transfer link"))?;
    if transfer.status != "unmatched" || linked.is_some() {
        return Ok(());
    }
    signal_transfer_tx(
        conn,
        "gateway_orphan_paid_order",
        &transfer,
        format!(
            "Binance Pay received {} {} (order {}) that matches no top-up",
            transfer.amount_text, transfer.currency, transfer.key
        ),
        time,
    )
}

// ---------------------------------------------------------------------------
// Expiry and risk retries

fn expire_orders_tx(conn: &Connection, time_at: chrono::DateTime<Utc>) -> Result<(), AppError> {
    let time = time_at.to_rfc3339();
    let due = {
        let mut statement = conn
            .prepare(
                "SELECT b.order_id, b.grace_until, a.poll_cursor_ms
                 FROM market_binance_pay_orders b
                 JOIN market_topup_orders o ON o.id = b.order_id
                 JOIN market_binance_pay_accounts a ON a.id = b.account_id
                 WHERE o.status IN ('pending', 'verifying') AND b.grace_until <= ?1",
            )
            .map_err(db_error("prepare Binance Pay expiry"))?;
        statement
            .query_map(params![time], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                ))
            })
            .map_err(db_error("query Binance Pay expiry"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read Binance Pay expiry"))?
    };
    for (order_id, grace_until, cursor) in due {
        let Some(grace) = parse_time(&grace_until) else {
            continue;
        };
        let covered = cursor.is_some_and(|cursor| cursor >= grace.timestamp_millis());
        if !covered && time_at < grace + chrono::Duration::minutes(FORCE_EXPIRE_MINUTES) {
            continue;
        }
        let changed = conn
            .execute(
                "UPDATE market_topup_orders
                 SET status = 'expired', updated_at = ?2, next_reconcile_at = NULL
                 WHERE id = ?1 AND status IN ('pending', 'verifying')",
                params![order_id, time],
            )
            .map_err(db_error("expire Binance Pay top-up"))?;
        if changed == 1 {
            finish_buyer_recheck_tx(conn, &order_id, Some("expired"))?;
            notify_topup_tx(conn, &order_id, "topup_closed_unpaid", &time)?;
        }
    }
    conn.execute(
        &format!(
            "DELETE FROM market_binance_pay_slots WHERE hold_until <= ?1
             AND NOT EXISTS (SELECT 1 FROM market_topup_orders o
                             WHERE o.id = market_binance_pay_slots.order_id
                               AND o.status IN {OPEN_ORDER_STATUSES})"
        ),
        params![time],
    )
    .map_err(db_error("release Binance Pay slots"))?;
    Ok(())
}

fn retry_risk_reviews_tx(
    conn: &Connection,
    time_at: chrono::DateTime<Utc>,
) -> Result<(), AppError> {
    let before = (time_at - chrono::Duration::seconds(RISK_RETRY_SECS)).to_rfc3339();
    let due = {
        let mut statement = conn
            .prepare(
                "SELECT account_id, binance_order_id FROM market_binance_pay_transfers
                 WHERE status = 'review' AND review_reason IN (?1, ?2, ?3) AND updated_at <= ?4
                 ORDER BY updated_at LIMIT 20",
            )
            .map_err(db_error("prepare Binance Pay risk retry"))?;
        statement
            .query_map(
                params![RISK_REASONS[0], RISK_REASONS[1], RISK_REASONS[2], before],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .map_err(db_error("query Binance Pay risk retry"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read Binance Pay risk retry"))?
    };
    for (account_id, key) in due {
        conn.execute(
            "UPDATE market_binance_pay_transfers SET updated_at = ?3
             WHERE account_id = ?1 AND binance_order_id = ?2",
            params![account_id, key, time_at.to_rfc3339()],
        )
        .map_err(db_error("touch Binance Pay risk retry"))?;
        evaluate_in_savepoint_tx(conn, &account_id, &key)?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Poller

struct PollJob {
    account_id: String,
    label: String,
    credential_revision: i64,
    client: BinanceClient,
    credentials: BinanceCredentials,
    start_ms: i64,
    end_ms: i64,
}

struct LeaseRow {
    sealed: SealedAccount,
    label: String,
    status: String,
    health: String,
    cursor: Option<i64>,
    last_poll_at: Option<String>,
    busy: bool,
    oldest_open: Option<String>,
}

pub(super) async fn run_poller(state: ServerState, mut shutdown: watch::Receiver<bool>) {
    let mut tick = tokio::time::interval(StdDuration::from_secs(TICK_SECS));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        let forced = tokio::select! {
            _ = tick.tick() => false,
            _ = WAKE.notified() => true,
            changed = shutdown.changed() => {
                if changed.is_err() || *shutdown.borrow() { break; }
                continue;
            }
        };
        if let Err(error) = poll_once(&state, forced).await {
            tracing::warn!(error = %error, "Binance Pay poll failed");
        }
    }
}

async fn poll_once(state: &ServerState, forced: bool) -> Result<(), AppError> {
    let runtime = &state.market_payments;
    let jobs = {
        let conn = state.store.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin Binance Pay poll"))?;
        let time_at = Utc::now();
        expire_orders_tx(&tx, time_at)?;
        retry_risk_reviews_tx(&tx, time_at)?;
        let jobs = lease_due_accounts_tx(&tx, runtime, time_at, forced)?;
        tx.commit()
            .map_err(db_error("commit Binance Pay poll lease"))?;
        jobs
    };
    if jobs.is_empty() {
        return Ok(());
    }
    let results = futures_util::future::join_all(jobs.into_iter().map(|job| async move {
        let result = fetch_window(&job).await;
        (job, result)
    }))
    .await;
    for (job, result) in results {
        let conn = state.store.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error("begin Binance Pay poll result"))?;
        if let Err(error) = apply_poll_result_tx(&tx, runtime, &job, result) {
            tracing::warn!(account_id = %job.account_id, error = %error, "Binance Pay poll result failed");
            drop(tx);
            continue;
        }
        tx.commit()
            .map_err(db_error("commit Binance Pay poll result"))?;
    }
    Ok(())
}

fn lease_due_accounts_tx(
    conn: &Connection,
    runtime: &MarketPaymentsRuntime,
    time_at: chrono::DateTime<Utc>,
    forced: bool,
) -> Result<Vec<PollJob>, AppError> {
    let time = time_at.to_rfc3339();
    let claim_since = (time_at - chrono::Duration::minutes(CLAIM_ACTIVE_MINUTES)).to_rfc3339();
    let rows = {
        let mut statement = conn
            .prepare(&format!(
                "SELECT {SEALED_COLUMNS}, label, status, health, poll_cursor_ms, last_poll_at,
                    EXISTS(SELECT 1 FROM market_binance_pay_orders b
                           JOIN market_topup_orders o ON o.id = b.order_id
                           WHERE b.account_id = a.id AND (
                               o.status IN ('pending', 'verifying')
                               OR (b.claimed_at >= ?2 AND b.matched_transfer_id IS NULL)
                               OR o.buyer_recheck_result IN ('queued', 'retrying'))),
                    (SELECT MIN(o.created_at) FROM market_binance_pay_orders b
                     JOIN market_topup_orders o ON o.id = b.order_id
                     WHERE b.account_id = a.id AND o.status IN ('pending', 'verifying'))
                 FROM market_binance_pay_accounts a
                 WHERE archived_at IS NULL
                   AND (poll_lease_until IS NULL OR poll_lease_until <= ?1)"
            ))
            .map_err(db_error("prepare Binance Pay due accounts"))?;
        statement
            .query_map(params![time, claim_since], |row| {
                Ok(LeaseRow {
                    sealed: sealed_row(row)?,
                    label: row.get(9)?,
                    status: row.get(10)?,
                    health: row.get(11)?,
                    cursor: row.get(12)?,
                    last_poll_at: row.get(13)?,
                    busy: row.get(14)?,
                    oldest_open: row.get(15)?,
                })
            })
            .map_err(db_error("query Binance Pay due accounts"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read Binance Pay due accounts"))?
    };
    let now_ms = time_at.timestamp_millis();
    let mut jobs = Vec::new();
    for row in rows {
        let catching_up = row
            .cursor
            .is_none_or(|cursor| now_ms - cursor > CATCH_UP_LAG_MS);
        let active = row.busy || catching_up;
        if row.status != "enabled" && !row.busy {
            continue;
        }
        if in_backoff(&row.sealed.id) {
            continue;
        }
        let cadence = if row.health == "failing" {
            FAILING_CADENCE_SECS
        } else if active {
            ACTIVE_CADENCE_SECS
        } else {
            IDLE_CADENCE_SECS
        };
        let last = row.last_poll_at.as_deref().and_then(parse_time);
        let due = match last {
            None => true,
            Some(last) => {
                let elapsed = (time_at - last).num_seconds();
                elapsed >= cadence
                    || (forced
                        && active
                        && row.health != "failing"
                        && elapsed >= FORCED_MIN_GAP_SECS)
            }
        };
        if !due {
            continue;
        }
        let secrets = match open_secrets(runtime, &row.sealed) {
            Ok(secrets) => secrets,
            Err(_) => {
                mark_unreadable_tx(conn, &row.sealed.id, &time)?;
                continue;
            }
        };
        let client = match client_for(
            &row.sealed.id,
            row.sealed.credential_revision,
            &secrets.proxy,
        ) {
            Ok(client) => client,
            Err(error) => {
                record_failure_tx(conn, &row.sealed.id, &row.label, &error, &time)?;
                continue;
            }
        };
        let base = match row.cursor {
            Some(cursor) => cursor,
            None => {
                let fallback = now_ms - MATCH_SKEW_MS;
                row.oldest_open
                    .as_deref()
                    .and_then(time_ms)
                    .map(|oldest| (oldest - MATCH_SKEW_MS).min(fallback))
                    .unwrap_or(fallback)
            }
        };
        let end_cap = now_ms;
        let start_ms = (base - WINDOW_OVERLAP_MS)
            .max(now_ms - LOOKBACK_CAP_MS)
            .max(0)
            .min(end_cap);
        let end_ms = end_cap.min(start_ms + MAX_WINDOW_MS);
        conn.execute(
            "UPDATE market_binance_pay_accounts SET poll_lease_until = ?2, last_poll_at = ?3
             WHERE id = ?1",
            params![
                row.sealed.id,
                (time_at + chrono::Duration::seconds(LEASE_SECS)).to_rfc3339(),
                time
            ],
        )
        .map_err(db_error("lease Binance Pay account"))?;
        jobs.push(PollJob {
            account_id: row.sealed.id.clone(),
            label: row.label,
            credential_revision: row.sealed.credential_revision,
            client,
            credentials: secrets.credentials,
            start_ms,
            end_ms,
        });
    }
    Ok(jobs)
}

async fn fetch_window(job: &PollJob) -> Result<client::FetchedWindow, ApiError> {
    let mut collector = WindowCollector::new(job.start_ms, job.end_ms)?;
    let mut queries = 0;
    while let Some(window) = collector.next_window() {
        if queries >= MAX_QUERIES_PER_POLL {
            break;
        }
        if queries > 0 {
            tokio::time::sleep(StdDuration::from_millis(QUERY_SPACING_MS)).await;
        }
        queries += 1;
        let page = job
            .client
            .pay_transactions(&job.credentials, window.start_ms, window.end_ms, PAGE_LIMIT)
            .await?;
        collector.accept_page(window, page)?;
    }
    collector.finish()
}

fn record_failure_tx(
    conn: &Connection,
    account_id: &str,
    label: &str,
    error: &ApiError,
    time: &str,
) -> Result<(), AppError> {
    set_backoff(account_id, error);
    let (failures, health): (i64, String) = conn
        .query_row(
            "SELECT consecutive_failures, health FROM market_binance_pay_accounts WHERE id = ?1",
            params![account_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_error("read Binance Pay account health"))?;
    let failures = failures.saturating_add(1);
    let next = if error.is_fatal() || failures >= FAILING_AFTER {
        "failing"
    } else {
        "degraded"
    };
    conn.execute(
        "UPDATE market_binance_pay_accounts
         SET health = ?2, consecutive_failures = ?3, last_error_code = ?4, last_error_at = ?5,
             poll_lease_until = NULL, updated_at = ?5
         WHERE id = ?1",
        params![account_id, next, failures, error.code, time],
    )
    .map_err(db_error("record Binance Pay failure"))?;
    if next == "failing" && health != "failing" {
        enqueue_owner_signal_tx(
            conn,
            "payment_channel_auth_failed",
            "binance_pay_account",
            account_id,
            serde_json::json!({
                "accountId": account_id,
                "reason": error.code,
                "summary": format!(
                    "Binance Pay account {label} cannot read its Pay history ({}); it takes no new orders until fixed",
                    error.code
                ),
            }),
            time,
        )?;
    }
    Ok(())
}

fn apply_poll_result_tx(
    conn: &Connection,
    runtime: &MarketPaymentsRuntime,
    job: &PollJob,
    result: Result<client::FetchedWindow, ApiError>,
) -> Result<(), AppError> {
    let time_at = Utc::now();
    let time = time_at.to_rfc3339();
    let fetched = match result {
        Ok(fetched) => fetched,
        Err(error) => {
            record_failure_tx(conn, &job.account_id, &job.label, &error, &time)?;
            for order_id in queued_rechecks_tx(conn, &job.account_id)? {
                finish_buyer_recheck_tx(conn, &order_id, None)?;
            }
            return Ok(());
        }
    };
    let previous_health: String = conn
        .query_row(
            "SELECT health FROM market_binance_pay_accounts WHERE id = ?1",
            params![job.account_id],
            |row| row.get(0),
        )
        .map_err(db_error("read Binance Pay account health"))?;
    conn.execute(
        "UPDATE market_binance_pay_accounts
         SET health = CASE WHEN credential_revision = ?4 THEN 'healthy' ELSE health END,
             consecutive_failures = CASE WHEN credential_revision = ?4 THEN 0
                                         ELSE consecutive_failures END,
             last_error_code = CASE WHEN credential_revision = ?4 THEN NULL
                                    ELSE last_error_code END,
             poll_lease_until = NULL, last_poll_ok_at = ?2,
             poll_cursor_ms = MAX(COALESCE(poll_cursor_ms, 0), ?3), updated_at = ?2
         WHERE id = ?1",
        params![
            job.account_id,
            time,
            fetched.covered_through_ms,
            job.credential_revision
        ],
    )
    .map_err(db_error("record Binance Pay poll"))?;
    if previous_health == "failing" {
        crate::market_notifications::owner_signal_tx(
            conn,
            "payment_channel_auth_failed",
            "binance_pay_account",
            &job.account_id,
            serde_json::json!({
                "accountId": job.account_id,
                "summary": format!("Binance Pay account {} recovered", job.label),
            }),
            &time,
            true,
        )?;
    }
    for transaction in &fetched.transactions {
        let Some(key) = record_transaction_tx(conn, runtime, &job.account_id, transaction, &time)?
        else {
            continue;
        };
        evaluate_in_savepoint_tx(conn, &job.account_id, &key)?;
        report_orphan_tx(conn, &job.account_id, &key, &time)?;
    }
    expire_orders_tx(conn, time_at)?;
    for order_id in queued_rechecks_tx(conn, &job.account_id)? {
        finish_buyer_recheck_from_order_tx(conn, &order_id)?;
    }
    Ok(())
}

fn queued_rechecks_tx(conn: &Connection, account_id: &str) -> Result<Vec<String>, AppError> {
    let mut statement = conn
        .prepare(
            "SELECT o.id FROM market_binance_pay_orders b
             JOIN market_topup_orders o ON o.id = b.order_id
             WHERE b.account_id = ?1 AND o.buyer_recheck_result IN ('queued', 'retrying')",
        )
        .map_err(db_error("prepare Binance Pay rechecks"))?;
    statement
        .query_map(params![account_id], |row| row.get::<_, String>(0))
        .map_err(db_error("query Binance Pay rechecks"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error("read Binance Pay rechecks"))
}

// ---------------------------------------------------------------------------
// Owner panel

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChannelSummary {
    id: String,
    display_name: String,
    rollout_state: String,
    version: i64,
    archived: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountView {
    id: String,
    label: String,
    binance_uid: String,
    api_key_hint: String,
    proxy_hint: String,
    receive_email: Option<String>,
    receive_link: Option<String>,
    status: String,
    health: String,
    consecutive_failures: i64,
    last_error_code: Option<String>,
    last_error_at: Option<String>,
    verified_at: String,
    last_poll_at: Option<String>,
    last_poll_ok_at: Option<String>,
    covered_through: Option<String>,
    version: i64,
    created_at: String,
    open_orders: i64,
    held_slots: i64,
    today_credited_count: i64,
    today_credited_minor: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TransferView {
    account_id: String,
    account_label: String,
    transfer_id: String,
    order_type: String,
    currency: String,
    amount: String,
    transaction_time: Option<String>,
    status: String,
    review_reason: Option<String>,
    order_id: Option<String>,
    first_seen_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewView {
    order_id: String,
    user_id: String,
    account_id: String,
    account_label: String,
    currency: String,
    amount_minor: i64,
    status: String,
    review_reason: Option<String>,
    claimed_transfer_id: Option<String>,
    created_at: String,
    updated_at: String,
    transfers: Vec<TransferView>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OwnerSummary {
    channel: Option<ChannelSummary>,
    accounts: Vec<AccountView>,
    reviews: Vec<ReviewView>,
    unmatched: Vec<TransferView>,
    server_time: String,
}

const TRANSFER_VIEW_SQL: &str = "SELECT t.account_id, a.label, t.binance_order_id, t.order_type,
        t.currency, t.amount_text, t.transaction_time_ms, t.status, t.review_reason, t.order_id,
        t.first_seen_at
     FROM market_binance_pay_transfers t
     JOIN market_binance_pay_accounts a ON a.id = t.account_id";

fn transfer_view_row(row: &crate::db::Row<'_>) -> crate::db::Result<TransferView> {
    Ok(TransferView {
        account_id: row.get(0)?,
        account_label: row.get(1)?,
        transfer_id: row.get(2)?,
        order_type: row.get(3)?,
        currency: row.get(4)?,
        amount: row.get(5)?,
        transaction_time: ms_to_rfc3339(row.get(6)?),
        status: row.get(7)?,
        review_reason: row.get(8)?,
        order_id: row.get(9)?,
        first_seen_at: row.get(10)?,
    })
}

fn owner_summary_tx(conn: &Connection) -> Result<OwnerSummary, AppError> {
    let time_at = Utc::now();
    let today = time_at
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .map(|midnight| midnight.and_utc().to_rfc3339())
        .unwrap_or_else(|| time_at.to_rfc3339());
    let time = time_at.to_rfc3339();
    let channel = conn
        .query_row(
            "SELECT id, display_name, rollout_state, version, archived_at IS NOT NULL
             FROM market_payment_channels WHERE gateway_kind = ?1
             ORDER BY archived_at IS NOT NULL, created_at, id LIMIT 1",
            params![GATEWAY_KIND],
            |row| {
                Ok(ChannelSummary {
                    id: row.get(0)?,
                    display_name: row.get(1)?,
                    rollout_state: row.get(2)?,
                    version: row.get(3)?,
                    archived: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(db_error("read Binance Pay channel"))?;
    let accounts = {
        let mut statement = conn
            .prepare(
                "SELECT a.id, a.label, a.binance_uid, a.api_key_hint, a.proxy_hint,
                        a.receive_email, a.receive_link, a.status, a.health,
                        a.consecutive_failures, a.last_error_code, a.last_error_at,
                        a.verified_at, a.last_poll_at, a.last_poll_ok_at, a.poll_cursor_ms,
                        a.version, a.created_at,
                        (SELECT COUNT(*) FROM market_binance_pay_orders b
                         JOIN market_topup_orders o ON o.id = b.order_id
                         WHERE b.account_id = a.id AND o.status IN ('pending', 'verifying')),
                        (SELECT COUNT(*) FROM market_binance_pay_slots s
                         WHERE s.account_id = a.id AND s.hold_until > ?1),
                        (SELECT COUNT(*) FROM market_binance_pay_orders b
                         JOIN market_topup_orders o ON o.id = b.order_id
                         WHERE b.account_id = a.id AND o.status = 'credited'
                           AND o.updated_at >= ?2),
                        (SELECT COALESCE(SUM(o.amount_minor), 0) FROM market_binance_pay_orders b
                         JOIN market_topup_orders o ON o.id = b.order_id
                         WHERE b.account_id = a.id AND o.status = 'credited'
                           AND o.updated_at >= ?2)
                 FROM market_binance_pay_accounts a
                 WHERE a.archived_at IS NULL
                 ORDER BY a.created_at, a.id",
            )
            .map_err(db_error("prepare Binance Pay accounts"))?;
        statement
            .query_map(params![time, today], |row| {
                Ok(AccountView {
                    id: row.get(0)?,
                    label: row.get(1)?,
                    binance_uid: row.get(2)?,
                    api_key_hint: row.get(3)?,
                    proxy_hint: row.get(4)?,
                    receive_email: row.get(5)?,
                    receive_link: row.get(6)?,
                    status: row.get(7)?,
                    health: row.get(8)?,
                    consecutive_failures: row.get(9)?,
                    last_error_code: row.get(10)?,
                    last_error_at: row.get(11)?,
                    verified_at: row.get(12)?,
                    last_poll_at: row.get(13)?,
                    last_poll_ok_at: row.get(14)?,
                    covered_through: row.get::<_, Option<i64>>(15)?.and_then(ms_to_rfc3339),
                    version: row.get(16)?,
                    created_at: row.get(17)?,
                    open_orders: row.get(18)?,
                    held_slots: row.get(19)?,
                    today_credited_count: row.get(20)?,
                    today_credited_minor: row.get(21)?,
                })
            })
            .map_err(db_error("query Binance Pay accounts"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read Binance Pay accounts"))?
    };
    let mut reviews = {
        let mut statement = conn
            .prepare(
                "SELECT o.id, o.user_id, b.account_id, a.label, b.currency, b.amount_minor,
                        o.status,
                        (SELECT detail_code FROM market_finance_reconciliation_cases c
                         WHERE c.object_kind = 'topup' AND c.object_id = o.id
                           AND c.status = 'open'
                         ORDER BY c.created_at DESC, c.id DESC LIMIT 1),
                        b.claimed_transfer_id, o.created_at, o.updated_at
                 FROM market_binance_pay_orders b
                 JOIN market_topup_orders o ON o.id = b.order_id
                 JOIN market_binance_pay_accounts a ON a.id = b.account_id
                 WHERE o.status = 'review_required'
                    OR EXISTS (SELECT 1 FROM market_binance_pay_transfers t
                               WHERE t.order_id = o.id AND t.status = 'review')
                 ORDER BY o.updated_at DESC, o.id DESC LIMIT 100",
            )
            .map_err(db_error("prepare Binance Pay reviews"))?;
        statement
            .query_map([], |row| {
                Ok(ReviewView {
                    order_id: row.get(0)?,
                    user_id: row.get(1)?,
                    account_id: row.get(2)?,
                    account_label: row.get(3)?,
                    currency: row.get(4)?,
                    amount_minor: row.get(5)?,
                    status: row.get(6)?,
                    review_reason: row.get(7)?,
                    claimed_transfer_id: row.get(8)?,
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                    transfers: Vec::new(),
                })
            })
            .map_err(db_error("query Binance Pay reviews"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read Binance Pay reviews"))?
    };
    for review in &mut reviews {
        let mut statement = conn
            .prepare(&format!(
                "{TRANSFER_VIEW_SQL} WHERE t.order_id = ?1 ORDER BY t.transaction_time_ms"
            ))
            .map_err(db_error("prepare Binance Pay review transfers"))?;
        review.transfers = statement
            .query_map(params![review.order_id], transfer_view_row)
            .map_err(db_error("query Binance Pay review transfers"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read Binance Pay review transfers"))?;
    }
    let since_ms = (time_at - chrono::Duration::days(30)).timestamp_millis();
    let unmatched = {
        let mut statement = conn
            .prepare(&format!(
                "{TRANSFER_VIEW_SQL}
                 WHERE t.order_id IS NULL AND t.status IN ('unmatched', 'review')
                   AND t.transaction_time_ms >= ?1
                 ORDER BY t.transaction_time_ms DESC LIMIT 100"
            ))
            .map_err(db_error("prepare Binance Pay orphans"))?;
        statement
            .query_map(params![since_ms], transfer_view_row)
            .map_err(db_error("query Binance Pay orphans"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read Binance Pay orphans"))?
    };
    Ok(OwnerSummary {
        channel,
        accounts,
        reviews,
        unmatched,
        server_time: time,
    })
}

async fn owner_summary(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = crate::api::require_admin_session(&state, &headers).await?;
    if !crate::api::is_finance_owner(&state.config, &session.email) {
        return Err(AppError::Forbidden(
            "Binance Pay settings are Router-owner only".into(),
        ));
    }
    let conn = state.store.conn.lock().await;
    Ok((no_store(), Json(owner_summary_tx(&conn)?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AddAccountRequest {
    label: String,
    api_key: String,
    api_secret: String,
    proxy_url: String,
    #[serde(default)]
    expected_uid: Option<String>,
    #[serde(default)]
    receive_email: Option<String>,
    #[serde(default)]
    receive_link: Option<String>,
}

impl Drop for AddAccountRequest {
    fn drop(&mut self) {
        self.api_key.zeroize();
        self.api_secret.zeroize();
        self.proxy_url.zeroize();
    }
}

async fn add_account(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(input): Json<AddAccountRequest>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = crate::market_finance_auth::write_owner_session(&state, &headers).await?;
    let label = validate_label(&input.label)?;
    let api_key = validate_api_field(&input.api_key, "MARKET_BINANCE_PAY_API_KEY_INVALID")?;
    let api_secret = validate_api_field(&input.api_secret, "MARKET_BINANCE_PAY_API_KEY_INVALID")?;
    let (proxy, proxy_hint) = normalize_proxy(&input.proxy_url)?;
    let expected_uid = input
        .expected_uid
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(validate_uid)
        .transpose()?;
    let receive_email = validate_email(input.receive_email.as_deref())?;
    let receive_link = validate_receive_link(input.receive_link.as_deref())?;
    let hint = key_hint(&api_key);
    let secrets = AccountSecrets {
        credentials: BinanceCredentials {
            api_key,
            api_secret,
        },
        proxy,
    };
    let client =
        BinanceClient::with_proxy(&secrets.proxy).map_err(|error| verify_failed(&error))?;
    let uid = client
        .verify_account(&secrets.credentials, expected_uid.as_deref())
        .await
        .map_err(|error| verify_failed(&error))?;
    let conn = state.store.conn.lock().await;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error("begin Binance Pay account"))?;
    let time = now();
    crate::market_finance_auth::require_live_session_tx(&tx, &session, &time)?;
    let duplicate: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM market_binance_pay_accounts
             WHERE binance_uid = ?1 AND archived_at IS NULL)",
            params![uid],
            |row| row.get(0),
        )
        .map_err(db_error("check Binance Pay account UID"))?;
    if duplicate {
        return Err(AppError::coded_conflict(
            "MARKET_BINANCE_PAY_ACCOUNT_EXISTS",
            "this Binance account is already registered",
            serde_json::json!({ "binanceUid": uid }),
        ));
    }
    let channel_id = ensure_channel_tx(&tx, &state.market_payments, &time)?;
    let id = Uuid::new_v4().to_string();
    let fields = seal_secrets(&state.market_payments, &id, 1, &secrets)?;
    tx.execute(
        "INSERT INTO market_binance_pay_accounts (
            id, channel_id, label, binance_uid, credential_revision, key_version,
            api_key_ciphertext, api_key_nonce, api_secret_ciphertext, api_secret_nonce,
            proxy_ciphertext, proxy_nonce, api_key_hint, proxy_hint, receive_email,
            receive_link, verified_at, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
                   ?16, ?16, ?16)",
        params![
            id,
            channel_id,
            label,
            uid,
            state.market_payments.cipher.version,
            fields.api_key.0,
            fields.api_key.1,
            fields.api_secret.0,
            fields.api_secret.1,
            fields.proxy.0,
            fields.proxy.1,
            hint,
            proxy_hint,
            receive_email,
            receive_link,
            time
        ],
    )
    .map_err(db_error("insert Binance Pay account"))?;
    audit_tx(
        &tx,
        &session.user_id,
        "binance_pay_account_added",
        "binance_pay_account",
        &id,
        None,
        &time,
    )?;
    tx.commit()
        .map_err(db_error("commit Binance Pay account"))?;
    wake();
    Ok((no_store(), Json(owner_summary_tx(&conn)?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateAccountRequest {
    label: String,
    #[serde(default)]
    receive_email: Option<String>,
    #[serde(default)]
    receive_link: Option<String>,
    expected_version: i64,
}

async fn update_account(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(account_id): Path<String>,
    Json(input): Json<UpdateAccountRequest>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = crate::market_finance_auth::write_owner_session(&state, &headers).await?;
    let label = validate_label(&input.label)?;
    let receive_email = validate_email(input.receive_email.as_deref())?;
    let receive_link = validate_receive_link(input.receive_link.as_deref())?;
    let conn = state.store.conn.lock().await;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error("begin Binance Pay account update"))?;
    let time = now();
    crate::market_finance_auth::require_live_session_tx(&tx, &session, &time)?;
    let changed = tx
        .execute(
            "UPDATE market_binance_pay_accounts
             SET label = ?2, receive_email = ?3, receive_link = ?4, version = version + 1,
                 updated_at = ?5
             WHERE id = ?1 AND version = ?6 AND archived_at IS NULL",
            params![
                account_id,
                label,
                receive_email,
                receive_link,
                time,
                input.expected_version
            ],
        )
        .map_err(db_error("update Binance Pay account"))?;
    if changed != 1 {
        return Err(AppError::Conflict(
            "Binance Pay account changed; reload".into(),
        ));
    }
    audit_tx(
        &tx,
        &session.user_id,
        "binance_pay_account_updated",
        "binance_pay_account",
        &account_id,
        None,
        &time,
    )?;
    tx.commit()
        .map_err(db_error("commit Binance Pay account update"))?;
    Ok((no_store(), Json(owner_summary_tx(&conn)?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateCredentialsRequest {
    #[serde(default)]
    api_key: Option<String>,
    #[serde(default)]
    api_secret: Option<String>,
    #[serde(default)]
    proxy_url: Option<String>,
    expected_version: i64,
}

impl Drop for UpdateCredentialsRequest {
    fn drop(&mut self) {
        self.api_key.zeroize();
        self.api_secret.zeroize();
        self.proxy_url.zeroize();
    }
}

/// Replace the key pair and/or the proxy. The new key must still belong to
/// the same Binance UID; history, slots and orders stay with the account.
async fn update_credentials(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(account_id): Path<String>,
    Json(input): Json<UpdateCredentialsRequest>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = crate::market_finance_auth::write_owner_session(&state, &headers).await?;
    let present = |value: &Option<String>| {
        value
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    let new_key = present(&input.api_key);
    let new_secret = present(&input.api_secret);
    let new_proxy = present(&input.proxy_url);
    if new_key.is_some() != new_secret.is_some() {
        return Err(invalid(
            "MARKET_BINANCE_PAY_API_KEY_INVALID",
            "replace the API key and secret together",
        ));
    }
    if new_key.is_none() && new_proxy.is_none() {
        return Err(AppError::BadRequest("nothing to change".into()));
    }
    let (uid, revision, mut secrets) = {
        let conn = state.store.conn.lock().await;
        let (uid, version): (String, i64) = conn
            .query_row(
                "SELECT binance_uid, version FROM market_binance_pay_accounts
                 WHERE id = ?1 AND archived_at IS NULL",
                params![account_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error("read Binance Pay account"))?
            .ok_or_else(|| AppError::NotFound("Binance Pay account not found".into()))?;
        if version != input.expected_version {
            return Err(AppError::Conflict(
                "Binance Pay account changed; reload".into(),
            ));
        }
        let sealed = read_sealed_tx(&conn, &account_id)?;
        (
            uid,
            sealed.credential_revision,
            open_secrets(&state.market_payments, &sealed)?,
        )
    };
    if let (Some(key), Some(secret)) = (new_key.as_deref(), new_secret.as_deref()) {
        secrets.credentials.api_key =
            validate_api_field(key, "MARKET_BINANCE_PAY_API_KEY_INVALID")?;
        secrets.credentials.api_secret =
            validate_api_field(secret, "MARKET_BINANCE_PAY_API_KEY_INVALID")?;
    }
    let mut proxy_hint = None;
    if let Some(proxy) = new_proxy.as_deref() {
        let (normalized, hint) = normalize_proxy(proxy)?;
        secrets.proxy = normalized;
        proxy_hint = Some(hint);
    }
    let client =
        BinanceClient::with_proxy(&secrets.proxy).map_err(|error| verify_failed(&error))?;
    client
        .verify_account(&secrets.credentials, Some(&uid))
        .await
        .map_err(|error| verify_failed(&error))?;
    let conn = state.store.conn.lock().await;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error("begin Binance Pay credentials"))?;
    let time = now();
    crate::market_finance_auth::require_live_session_tx(&tx, &session, &time)?;
    let next_revision = revision + 1;
    let fields = seal_secrets(&state.market_payments, &account_id, next_revision, &secrets)?;
    let changed = tx
        .execute(
            "UPDATE market_binance_pay_accounts
             SET credential_revision = ?2, key_version = ?3, api_key_ciphertext = ?4,
                 api_key_nonce = ?5, api_secret_ciphertext = ?6, api_secret_nonce = ?7,
                 proxy_ciphertext = ?8, proxy_nonce = ?9, api_key_hint = ?10,
                 proxy_hint = COALESCE(?11, proxy_hint), health = 'healthy',
                 consecutive_failures = 0, last_error_code = NULL, last_error_at = NULL,
                 verified_at = ?12, poll_lease_until = NULL, version = version + 1,
                 updated_at = ?12
             WHERE id = ?1 AND version = ?13 AND credential_revision = ?14
               AND archived_at IS NULL",
            params![
                account_id,
                next_revision,
                state.market_payments.cipher.version,
                fields.api_key.0,
                fields.api_key.1,
                fields.api_secret.0,
                fields.api_secret.1,
                fields.proxy.0,
                fields.proxy.1,
                key_hint(&secrets.credentials.api_key),
                proxy_hint,
                time,
                input.expected_version,
                revision
            ],
        )
        .map_err(db_error("update Binance Pay credentials"))?;
    if changed != 1 {
        return Err(AppError::Conflict(
            "Binance Pay account changed; reload".into(),
        ));
    }
    audit_tx(
        &tx,
        &session.user_id,
        "binance_pay_account_credentials_replaced",
        "binance_pay_account",
        &account_id,
        None,
        &time,
    )?;
    tx.commit()
        .map_err(db_error("commit Binance Pay credentials"))?;
    forget_client(&account_id);
    wake();
    Ok((no_store(), Json(owner_summary_tx(&conn)?)))
}

/// Re-run the read-only check with the stored key and proxy. Success clears
/// a failing state; failure is recorded and returned.
async fn verify_account(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(account_id): Path<String>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = crate::market_finance_auth::write_owner_session(&state, &headers).await?;
    let (uid, label, revision, secrets) = {
        let conn = state.store.conn.lock().await;
        let (uid, label): (String, String) = conn
            .query_row(
                "SELECT binance_uid, label FROM market_binance_pay_accounts
                 WHERE id = ?1 AND archived_at IS NULL",
                params![account_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error("read Binance Pay account"))?
            .ok_or_else(|| AppError::NotFound("Binance Pay account not found".into()))?;
        let sealed = read_sealed_tx(&conn, &account_id)?;
        (
            uid,
            label,
            sealed.credential_revision,
            open_secrets(&state.market_payments, &sealed)?,
        )
    };
    forget_client(&account_id);
    let result = match BinanceClient::with_proxy(&secrets.proxy) {
        Ok(client) => client
            .verify_account(&secrets.credentials, Some(&uid))
            .await
            .map(|_| ()),
        Err(error) => Err(error),
    };
    let conn = state.store.conn.lock().await;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error("begin Binance Pay verification"))?;
    let time = now();
    crate::market_finance_auth::require_live_session_tx(&tx, &session, &time)?;
    match &result {
        Ok(()) => {
            let previous: String = tx
                .query_row(
                    "SELECT health FROM market_binance_pay_accounts WHERE id = ?1",
                    params![account_id],
                    |row| row.get(0),
                )
                .map_err(db_error("read Binance Pay account health"))?;
            tx.execute(
                "UPDATE market_binance_pay_accounts
                 SET health = 'healthy', consecutive_failures = 0, last_error_code = NULL,
                     last_error_at = NULL, verified_at = ?2, updated_at = ?2
                 WHERE id = ?1 AND credential_revision = ?3",
                params![account_id, time, revision],
            )
            .map_err(db_error("record Binance Pay verification"))?;
            if previous == "failing" {
                crate::market_notifications::owner_signal_tx(
                    &tx,
                    "payment_channel_auth_failed",
                    "binance_pay_account",
                    &account_id,
                    serde_json::json!({
                        "accountId": account_id,
                        "summary": format!("Binance Pay account {label} verified again"),
                    }),
                    &time,
                    true,
                )?;
            }
        }
        Err(error) => record_failure_tx(&tx, &account_id, &label, error, &time)?,
    }
    audit_tx(
        &tx,
        &session.user_id,
        "binance_pay_account_verified",
        "binance_pay_account",
        &account_id,
        result.as_ref().err().map(|error| error.code),
        &time,
    )?;
    tx.commit()
        .map_err(db_error("commit Binance Pay verification"))?;
    if let Err(error) = result {
        return Err(verify_failed(&error));
    }
    wake();
    Ok((no_store(), Json(owner_summary_tx(&conn)?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StatusRequest {
    status: String,
    expected_version: i64,
}

async fn set_status(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(account_id): Path<String>,
    Json(input): Json<StatusRequest>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = crate::market_finance_auth::write_owner_session(&state, &headers).await?;
    if !matches!(input.status.as_str(), "enabled" | "disabled") {
        return Err(AppError::BadRequest(
            "status must be enabled or disabled".into(),
        ));
    }
    let conn = state.store.conn.lock().await;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error("begin Binance Pay status"))?;
    let time = now();
    crate::market_finance_auth::require_live_session_tx(&tx, &session, &time)?;
    let changed = tx
        .execute(
            "UPDATE market_binance_pay_accounts
             SET status = ?2, version = version + 1, updated_at = ?3
             WHERE id = ?1 AND version = ?4 AND archived_at IS NULL",
            params![account_id, input.status, time, input.expected_version],
        )
        .map_err(db_error("update Binance Pay status"))?;
    if changed != 1 {
        return Err(AppError::Conflict(
            "Binance Pay account changed; reload".into(),
        ));
    }
    audit_tx(
        &tx,
        &session.user_id,
        if input.status == "enabled" {
            "binance_pay_account_enabled"
        } else {
            "binance_pay_account_disabled"
        },
        "binance_pay_account",
        &account_id,
        None,
        &time,
    )?;
    tx.commit().map_err(db_error("commit Binance Pay status"))?;
    Ok((no_store(), Json(owner_summary_tx(&conn)?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ArchiveRequest {
    expected_version: i64,
}

/// Archive an account once nothing can still arrive for it: no open order
/// and no held slot. Its transfers and history stay for the audit trail.
async fn archive_account(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(account_id): Path<String>,
    Json(input): Json<ArchiveRequest>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = crate::market_finance_auth::write_owner_session(&state, &headers).await?;
    let conn = state.store.conn.lock().await;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error("begin Binance Pay archive"))?;
    let time = now();
    crate::market_finance_auth::require_live_session_tx(&tx, &session, &time)?;
    let busy: bool = tx
        .query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM market_binance_pay_orders b
                     JOIN market_topup_orders o ON o.id = b.order_id
                     WHERE b.account_id = ?1
                       AND (o.status IN {OPEN_ORDER_STATUSES} OR o.status = 'review_required'))
                 OR EXISTS(SELECT 1 FROM market_binance_pay_slots
                     WHERE account_id = ?1 AND hold_until > ?2)
                 OR EXISTS(SELECT 1 FROM market_binance_pay_transfers
                     WHERE account_id = ?1 AND status IN ('unmatched', 'review')
                       AND (order_id IS NOT NULL OR review_reason IS NOT NULL))"
            ),
            params![account_id, time],
            |row| row.get(0),
        )
        .map_err(db_error("check Binance Pay account usage"))?;
    if busy {
        return Err(AppError::coded_conflict(
            "MARKET_BINANCE_PAY_ACCOUNT_BUSY",
            "this account still has open orders, held slots or transfers to review",
            serde_json::json!({}),
        ));
    }
    let changed = tx
        .execute(
            "UPDATE market_binance_pay_accounts
             SET archived_at = ?2, status = 'disabled', poll_lease_until = NULL,
                 version = version + 1, updated_at = ?2
             WHERE id = ?1 AND version = ?3 AND archived_at IS NULL",
            params![account_id, time, input.expected_version],
        )
        .map_err(db_error("archive Binance Pay account"))?;
    if changed != 1 {
        return Err(AppError::Conflict(
            "Binance Pay account changed; reload".into(),
        ));
    }
    tx.execute(
        "DELETE FROM market_binance_pay_slots WHERE account_id = ?1",
        params![account_id],
    )
    .map_err(db_error("release archived Binance Pay slots"))?;
    audit_tx(
        &tx,
        &session.user_id,
        "binance_pay_account_archived",
        "binance_pay_account",
        &account_id,
        None,
        &time,
    )?;
    tx.commit()
        .map_err(db_error("commit Binance Pay archive"))?;
    forget_client(&account_id);
    Ok((no_store(), Json(owner_summary_tx(&conn)?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ResolveRequest {
    action: String,
    #[serde(default)]
    transfer_id: Option<String>,
    expected_updated_at: String,
    #[serde(default)]
    reason_code: Option<String>,
}

fn reason_or(reason: Option<&str>, fallback: &'static str) -> Result<String, AppError> {
    match reason.map(str::trim).filter(|reason| !reason.is_empty()) {
        Some(reason) if valid_reason_code(reason) => Ok(reason.to_owned()),
        Some(_) => Err(AppError::BadRequest("invalid reason code".into())),
        None => Ok(fallback.to_owned()),
    }
}

/// Settle a held Binance Pay top-up by hand: credit it against a recorded
/// transfer the Owner checked in the Binance app, or close it unpaid.
async fn resolve_order(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(order_id): Path<String>,
    Json(input): Json<ResolveRequest>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = crate::market_finance_auth::write_owner_session(&state, &headers).await?;
    let conn = state.store.conn.lock().await;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error("begin Binance Pay resolution"))?;
    let time = now();
    crate::market_finance_auth::require_live_session_tx(&tx, &session, &time)?;
    let order = order_facts_tx(&tx, &order_id)?;
    let (updated_at, account_id): (String, String) = tx
        .query_row(
            "SELECT o.updated_at, b.account_id FROM market_topup_orders o
             JOIN market_binance_pay_orders b ON b.order_id = o.id WHERE o.id = ?1",
            params![order_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_error("read Binance Pay order revision"))?;
    if updated_at != input.expected_updated_at {
        return Err(AppError::Conflict(
            "top-up changed; reload before resolving".into(),
        ));
    }
    if order.status == "credited" {
        return Err(AppError::Conflict("top-up is already credited".into()));
    }
    match input.action.as_str() {
        "credit" => {
            let reason = reason_or(input.reason_code.as_deref(), "owner_verified_payment")?;
            let key = input
                .transfer_id
                .as_deref()
                .and_then(binance_id)
                .ok_or_else(|| AppError::BadRequest("choose the transfer to credit".into()))?;
            let transfer = read_transfer_tx(&tx, &account_id, &key)?;
            let linked: Option<String> = tx
                .query_row(
                    "SELECT order_id FROM market_binance_pay_transfers
                     WHERE account_id = ?1 AND binance_order_id = ?2",
                    params![account_id, key],
                    |row| row.get(0),
                )
                .map_err(db_error("read Binance Pay transfer link"))?;
            if !matches!(transfer.status.as_str(), "unmatched" | "review")
                || linked.as_deref().is_some_and(|linked| linked != order_id)
            {
                return Err(AppError::Conflict(
                    "this transfer belongs to another top-up or was already settled".into(),
                ));
            }
            let receipt = receipt_fingerprint(&order, &transfer);
            tx.execute(
                "INSERT INTO market_topup_receipts (
                    order_id, chain, token_id, tx_id, settled_amount, confirmations,
                    receipt_fingerprint, observed_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7)",
                params![
                    order_id,
                    CHAIN,
                    token_for(&order.currency)?,
                    key,
                    transfer.amount_text,
                    receipt,
                    time
                ],
            )
            .map_err(|error| {
                if error.to_string().contains("UNIQUE") {
                    AppError::Conflict("this transfer was already credited".into())
                } else {
                    AppError::Internal(format!("record Binance Pay receipt failed: {error}"))
                }
            })?;
            let journal = crate::market_wallet::credit_manual_topup_tx(
                &tx,
                &order.user_id,
                &order_id,
                order.amount_minor,
                &receipt,
                &time,
            )?;
            if !journal.inserted {
                return Err(AppError::Internal(
                    "manual top-up journal already exists".into(),
                ));
            }
            let paid_at = ms_to_rfc3339(transfer.time_ms).unwrap_or_else(|| time.clone());
            let changed = tx
                .execute(
                    "UPDATE market_topup_orders
                     SET status = 'credited', gateway_order_id = ?2, credited_journal_id = ?3,
                         paid_at = ?4, updated_at = ?5, next_reconcile_at = NULL,
                         reconcile_hint_pending = 0
                     WHERE id = ?1 AND updated_at = ?6 AND status != 'credited'",
                    params![order_id, key, journal.id, paid_at, time, updated_at],
                )
                .map_err(db_error("mark Binance Pay top-up credited"))?;
            if changed != 1 {
                return Err(AppError::Conflict(
                    "top-up changed during manual credit".into(),
                ));
            }
            owner_actions::resolve_order_cases_tx(
                &tx,
                &order_id,
                &session.user_id,
                &reason,
                &time,
            )?;
            owner_actions::record_action_tx(
                &tx,
                &order_id,
                "credit_manual_claim",
                &session.user_id,
                order.amount_minor,
                0,
                &format!("binance:{key}"),
                &reason,
                &journal.id,
                &time,
            )?;
            audit_tx(
                &tx,
                &session.user_id,
                "topup_binance_manual_credited",
                "topup",
                &order_id,
                Some(&reason),
                &time,
            )?;
            settle_matched_tx(&tx, &order, &transfer, &time)?;
            finish_buyer_recheck_tx(&tx, &order_id, Some("credited"))?;
            notify_topup_tx(&tx, &order_id, "topup_credited", &time)?;
        }
        "dismiss" => {
            let reason = reason_or(input.reason_code.as_deref(), "owner_dismissed")?;
            owner_actions::resolve_order_cases_tx(
                &tx,
                &order_id,
                &session.user_id,
                &reason,
                &time,
            )?;
            let changed = tx
                .execute(
                    "UPDATE market_topup_orders
                     SET status = 'expired', updated_at = ?2, next_reconcile_at = NULL
                     WHERE id = ?1 AND updated_at = ?3 AND status != 'credited'",
                    params![order_id, time, updated_at],
                )
                .map_err(db_error("dismiss Binance Pay top-up"))?;
            if changed != 1 {
                return Err(AppError::Conflict("top-up changed; reload".into()));
            }
            tx.execute(
                "UPDATE market_binance_pay_transfers
                 SET status = 'ignored', updated_at = ?2
                 WHERE order_id = ?1 AND status IN ('unmatched', 'review')",
                params![order_id, time],
            )
            .map_err(db_error("ignore Binance Pay transfers"))?;
            audit_tx(
                &tx,
                &session.user_id,
                "topup_binance_dismissed",
                "topup",
                &order_id,
                Some(&reason),
                &time,
            )?;
            finish_buyer_recheck_tx(&tx, &order_id, Some("expired"))?;
            notify_topup_tx(&tx, &order_id, "topup_closed_unpaid", &time)?;
        }
        _ => {
            return Err(AppError::BadRequest(
                "action must be credit or dismiss".into(),
            ));
        }
    }
    tx.commit()
        .map_err(db_error("commit Binance Pay resolution"))?;
    Ok((no_store(), Json(owner_summary_tx(&conn)?)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IgnoreTransferRequest {
    account_id: String,
    transfer_id: String,
    #[serde(default)]
    reason_code: Option<String>,
}

/// Mark a transfer handled outside the Router (refunded, a personal
/// transfer, a duplicate already returned).
async fn ignore_transfer(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(input): Json<IgnoreTransferRequest>,
) -> Result<impl axum::response::IntoResponse, AppError> {
    let session = crate::market_finance_auth::write_owner_session(&state, &headers).await?;
    let reason = reason_or(input.reason_code.as_deref(), "owner_ignored")?;
    let key = binance_id(&input.transfer_id)
        .ok_or_else(|| AppError::BadRequest("invalid transfer id".into()))?;
    let conn = state.store.conn.lock().await;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error("begin Binance Pay ignore"))?;
    let time = now();
    crate::market_finance_auth::require_live_session_tx(&tx, &session, &time)?;
    let changed = tx
        .execute(
            "UPDATE market_binance_pay_transfers
             SET status = 'ignored', review_reason = COALESCE(review_reason, ?3), updated_at = ?4
             WHERE account_id = ?1 AND binance_order_id = ?2 AND status IN ('unmatched', 'review')",
            params![input.account_id, key, reason, time],
        )
        .map_err(db_error("ignore Binance Pay transfer"))?;
    if changed != 1 {
        return Err(AppError::Conflict(
            "transfer not found or already settled".into(),
        ));
    }
    audit_tx(
        &tx,
        &session.user_id,
        "binance_pay_transfer_ignored",
        "binance_pay_transfer",
        &format!("{}:{key}", input.account_id),
        Some(&reason),
        &time,
    )?;
    crate::market_notifications::owner_signal_tx(
        &tx,
        "gateway_orphan_paid_order",
        "binance_pay_transfer",
        &format!("{}:{key}", input.account_id),
        serde_json::json!({ "summary": format!("Binance Pay transfer {key} handled by the Owner") }),
        &time,
        true,
    )?;
    tx.commit().map_err(db_error("commit Binance Pay ignore"))?;
    Ok((no_store(), Json(owner_summary_tx(&conn)?)))
}

pub(super) fn router() -> Router<ServerState> {
    Router::new()
        .route(
            "/v1/market-wallet/binance-pay/availability",
            get(availability),
        )
        .route("/v1/market-wallet/binance-pay/orders", post(create_order))
        .route("/v1/market-wallet/binance-pay/orders/:id", get(get_order))
        .route(
            "/v1/market-wallet/binance-pay/orders/:id/claim",
            post(claim_order),
        )
        .route("/v1/admin/binance-pay", get(owner_summary))
        .route("/v1/admin/binance-pay/accounts", post(add_account))
        .route("/v1/admin/binance-pay/accounts/:id", put(update_account))
        .route(
            "/v1/admin/binance-pay/accounts/:id/credentials",
            put(update_credentials),
        )
        .route(
            "/v1/admin/binance-pay/accounts/:id/verify",
            post(verify_account),
        )
        .route("/v1/admin/binance-pay/accounts/:id/status", put(set_status))
        .route(
            "/v1/admin/binance-pay/accounts/:id/archive",
            post(archive_account),
        )
        .route(
            "/v1/admin/binance-pay/orders/:id/resolve",
            post(resolve_order),
        )
        .route(
            "/v1/admin/binance-pay/transfers/ignore",
            post(ignore_transfer),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proxies_are_normalized_to_remote_dns() {
        let (url, hint) = normalize_proxy("socks5://user:pa%40ss@10.0.0.1:1080").unwrap();
        assert_eq!(url.as_str(), "socks5h://user:pa%40ss@10.0.0.1:1080");
        assert_eq!(hint, "socks5h://***@10.0.0.1:1080");
        let (url, hint) = normalize_proxy("socks5h://proxy.example:9050/").unwrap();
        assert_eq!(url.as_str(), "socks5h://proxy.example:9050");
        assert_eq!(hint, "socks5h://proxy.example:9050");
        assert!(normalize_proxy("http://proxy.example:8080").is_err());
        assert!(normalize_proxy("socks5h://proxy.example").is_err());
        assert!(normalize_proxy("socks5h://proxy.example:1080/x").is_err());
        assert!(normalize_proxy("socks5h://proxy.example:1080?a=1").is_err());
    }

    #[test]
    fn receive_links_must_be_binance() {
        assert!(validate_receive_link(Some("https://app.binance.com/qr/abc")).is_ok());
        assert!(validate_receive_link(Some("https://binance.com.evil.io/x")).is_err());
        assert!(validate_receive_link(Some("http://app.binance.com/x")).is_err());
        assert_eq!(validate_receive_link(Some("  ")).unwrap(), None);
    }

    #[test]
    fn claimed_ids_are_canonical_digits() {
        assert_eq!(binance_id(" 000123456789 "), Some("123456789".into()));
        assert_eq!(binance_id("1234567"), None);
        assert_eq!(binance_id("12345678a"), None);
    }

    #[test]
    fn key_hints_show_the_last_four_characters() {
        assert_eq!(key_hint("abcdefghijklmnop"), "…mnop");
    }
}
