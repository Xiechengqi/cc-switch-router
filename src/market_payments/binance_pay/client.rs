//! Read-only Binance API client for one receiving account.
//!
//! Every account has its own socks5h egress, so each account gets its own
//! `reqwest::Client`. Only three endpoints are used: the unsigned server-time
//! probe, the API-key restriction check and the Pay transaction history. A
//! key with any trading, withdrawal or transfer permission is refused.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::time::Duration;

use chrono::Utc;
use futures_util::StreamExt;
use hmac::{Hmac, Mac};
use reqwest::StatusCode;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use sha2::Sha256;
use url::Url;
use zeroize::Zeroizing;

pub(super) const API_BASE: &str = "https://api.binance.com";
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
/// Binance returns at most this many rows per Pay history query. A full page
/// means the window may hold more, so it is split in half and re-queried.
pub(super) const PAGE_LIMIT: usize = 100;
const DISCOVERY_DAYS: i64 = 30;

pub(super) struct Credentials {
    pub api_key: Zeroizing<String>,
    pub api_secret: Zeroizing<String>,
}

#[derive(Clone)]
pub(super) struct Client {
    http: reqwest::Client,
    base: Url,
}

#[derive(Debug, Clone)]
pub(super) struct ApiError {
    pub code: &'static str,
    pub retry_after_secs: Option<u64>,
}

impl ApiError {
    pub(super) fn new(code: &'static str) -> Self {
        Self {
            code,
            retry_after_secs: None,
        }
    }

    /// Errors that mean this account cannot be used until the Owner acts:
    /// the egress region is blocked, the IP is banned or the key is refused.
    pub(super) fn is_fatal(&self) -> bool {
        matches!(
            self.code,
            "BINANCE_REGION_RESTRICTED"
                | "BINANCE_IP_BANNED"
                | "BINANCE_CREDENTIALS_REJECTED"
                | "READ_PERMISSION_REQUIRED"
                | "DANGEROUS_PERMISSION_ENABLED"
        )
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PayTransaction {
    #[serde(default)]
    pub order_id: serde_json::Value,
    #[serde(default)]
    pub order_type: String,
    #[serde(default)]
    pub transaction_id: String,
    pub transaction_time: i64,
    pub amount: String,
    pub currency: String,
    #[serde(default)]
    pub counterparty_id: serde_json::Value,
    #[serde(default)]
    pub payer_info: PartyInfo,
    #[serde(default)]
    pub receiver_info: PartyInfo,
}

impl PayTransaction {
    /// The Binance Pay order ID (the 18-digit "订单号" the payer sees), or
    /// the transaction ID when the row carries no order ID.
    pub(super) fn key(&self) -> String {
        value_as_identifier(&self.order_id).unwrap_or_else(|| self.transaction_id.trim().to_owned())
    }

    /// The counterparty UID of an incoming transfer.
    pub(super) fn payer_uid(&self) -> Option<String> {
        self.payer_info
            .uid()
            .or_else(|| value_as_identifier(&self.counterparty_id))
    }
}

#[derive(Debug, Default, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PartyInfo {
    #[serde(default)]
    pub binance_id: serde_json::Value,
}

impl PartyInfo {
    pub(super) fn uid(&self) -> Option<String> {
        value_as_identifier(&self.binance_id)
    }
}

/// A canonical positive decimal identifier of at most 20 digits.
pub(super) fn value_as_identifier(value: &serde_json::Value) -> Option<String> {
    let value = match value {
        serde_json::Value::String(value) => value.trim().to_owned(),
        serde_json::Value::Number(value) => value.to_string(),
        _ => return None,
    };
    if value.is_empty() || value.len() > 20 || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let value = value.trim_start_matches('0');
    (!value.is_empty()).then(|| value.to_owned())
}

#[derive(Debug, Default, Deserialize)]
struct AccountEnvelope {
    #[serde(default)]
    uid: serde_json::Value,
}

/// Binance omits the flags that do not apply to a key, so a missing flag is
/// an ungranted permission. Unknown `enable*`/`permit*` flags still count as
/// dangerous unless explicitly false, and a missing `enableReading` fails
/// verification.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ApiRestrictions {
    enable_reading: bool,
    enable_withdrawals: bool,
    enable_internal_transfer: bool,
    permits_universal_transfer: bool,
    enable_spot_and_margin_trading: bool,
    enable_margin: bool,
    enable_futures: bool,
    enable_portfolio_margin_trading: bool,
    enable_vanilla_options: bool,
    enable_fix_api_trade: bool,
    #[serde(flatten)]
    additional_fields: BTreeMap<String, serde_json::Value>,
}

impl ApiRestrictions {
    fn has_dangerous_permissions(&self) -> bool {
        self.enable_withdrawals
            || self.enable_internal_transfer
            || self.permits_universal_transfer
            || self.enable_spot_and_margin_trading
            || self.enable_margin
            || self.enable_futures
            || self.enable_portfolio_margin_trading
            || self.enable_vanilla_options
            || self.enable_fix_api_trade
            || self.additional_fields.iter().any(|(name, value)| {
                let normalized = name.to_ascii_lowercase();
                let permission_like =
                    normalized.starts_with("enable") || normalized.starts_with("permit");
                let explicitly_safe =
                    normalized == "enablefixreadonly" && value.as_bool().is_some();
                permission_like && !explicitly_safe && value.as_bool() != Some(false)
            })
    }
}

#[derive(Debug, Deserialize)]
struct PayTransactionsEnvelope {
    data: Vec<PayTransaction>,
    success: bool,
}

#[derive(Debug, Deserialize)]
struct ErrorEnvelope {
    code: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TimeEnvelope {
    server_time: i64,
}

impl Client {
    /// `proxy` is a normalized `socks5h://` URL; DNS resolves at the proxy.
    pub(super) fn with_proxy(proxy: &str) -> Result<Self, ApiError> {
        let base = Url::parse(API_BASE).map_err(|_| ApiError::new("BINANCE_URL_INVALID"))?;
        let proxy =
            reqwest::Proxy::all(proxy).map_err(|_| ApiError::new("BINANCE_PROXY_INVALID"))?;
        let http = reqwest::Client::builder()
            .user_agent("tokenswitch-router/1 binance-pay")
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .pool_idle_timeout(Duration::from_secs(30))
            .pool_max_idle_per_host(4)
            .no_proxy()
            .proxy(proxy)
            .build()
            .map_err(|_| ApiError::new("BINANCE_PROXY_INVALID"))?;
        Ok(Self { http, base })
    }

    pub(super) async fn probe(&self) -> Result<(), ApiError> {
        let url = self
            .base
            .join("/api/v3/time")
            .map_err(|_| ApiError::new("BINANCE_URL_INVALID"))?;
        let response: TimeEnvelope = self.execute_json(self.http.get(url)).await?;
        if response.server_time <= 0 {
            return Err(ApiError::new("BINANCE_RESPONSE_INVALID"));
        }
        Ok(())
    }

    pub(super) async fn verify_permissions(
        &self,
        credentials: &Credentials,
    ) -> Result<(), ApiError> {
        let restrictions: ApiRestrictions = self
            .signed_get(
                "/sapi/v1/account/apiRestrictions",
                BTreeMap::new(),
                credentials,
            )
            .await?;
        if !restrictions.enable_reading {
            return Err(ApiError::new("READ_PERMISSION_REQUIRED"));
        }
        if restrictions.has_dangerous_permissions() {
            return Err(ApiError::new("DANGEROUS_PERMISSION_ENABLED"));
        }
        Ok(())
    }

    /// Probe, check the key is read-only, then prove which UID the key
    /// belongs to. The signed spot account endpoint reports it directly;
    /// when it does not, the last 30 days of Pay history must name exactly
    /// one UID: the receiver of an incoming transfer or the payer of an
    /// outgoing one. With `expected`, the proven UID must match it.
    pub(super) async fn verify_account(
        &self,
        credentials: &Credentials,
        expected: Option<&str>,
    ) -> Result<String, ApiError> {
        self.probe().await?;
        self.verify_permissions(credentials).await?;
        let mut parameters = BTreeMap::new();
        parameters.insert("omitZeroBalances", "true".to_owned());
        let account: AccountEnvelope = self
            .signed_get("/api/v3/account", parameters, credentials)
            .await?;
        if let Some(uid) = value_as_identifier(&account.uid) {
            if !(6..=20).contains(&uid.len()) {
                return Err(ApiError::new("BINANCE_RESPONSE_INVALID"));
            }
            if expected.is_some_and(|expected| expected != uid) {
                return Err(ApiError::new("ACCOUNT_UID_MISMATCH"));
            }
            return Ok(uid);
        }
        let end_ms = Utc::now().timestamp_millis();
        let start_ms = end_ms.saturating_sub(DISCOVERY_DAYS * 24 * 60 * 60 * 1_000);
        let transactions = self
            .pay_transactions(credentials, start_ms, end_ms, PAGE_LIMIT)
            .await?;
        let observed = transactions
            .iter()
            .filter_map(|transaction| {
                parse_decimal_units(&transaction.amount, 100_000_000)
                    .ok()
                    .and_then(|amount| match amount.cmp(&0) {
                        std::cmp::Ordering::Greater => transaction.receiver_info.uid(),
                        std::cmp::Ordering::Less => transaction.payer_info.uid(),
                        std::cmp::Ordering::Equal => None,
                    })
            })
            .collect::<BTreeSet<_>>();
        if observed.iter().any(|uid| !(6..=20).contains(&uid.len())) {
            return Err(ApiError::new("BINANCE_RESPONSE_INVALID"));
        }
        let mut observed = observed.into_iter();
        let Some(uid) = observed.next() else {
            return Err(ApiError::new("ACCOUNT_UID_UNCONFIRMED"));
        };
        if observed.next().is_some() {
            return Err(ApiError::new("ACCOUNT_UID_AMBIGUOUS"));
        }
        if expected.is_some_and(|expected| expected != uid) {
            return Err(ApiError::new("ACCOUNT_UID_MISMATCH"));
        }
        Ok(uid)
    }

    pub(super) async fn pay_transactions(
        &self,
        credentials: &Credentials,
        start_ms: i64,
        end_ms: i64,
        limit: usize,
    ) -> Result<Vec<PayTransaction>, ApiError> {
        let mut parameters = BTreeMap::new();
        parameters.insert("endTime", end_ms.to_string());
        parameters.insert("limit", limit.clamp(1, PAGE_LIMIT).to_string());
        parameters.insert("startTime", start_ms.to_string());
        let envelope: PayTransactionsEnvelope = self
            .signed_get("/sapi/v1/pay/transactions", parameters, credentials)
            .await?;
        if !envelope.success {
            return Err(ApiError::new("BINANCE_PAY_QUERY_REJECTED"));
        }
        if envelope.data.iter().any(|transaction| {
            let id = transaction.transaction_id.trim();
            id.is_empty() || id.len() > 256 || transaction.key().len() > 256
        }) {
            return Err(ApiError::new("BINANCE_RESPONSE_INVALID"));
        }
        Ok(envelope.data)
    }

    async fn signed_get<T: DeserializeOwned>(
        &self,
        path: &str,
        mut parameters: BTreeMap<&str, String>,
        credentials: &Credentials,
    ) -> Result<T, ApiError> {
        parameters.insert("recvWindow", "10000".into());
        parameters.insert("timestamp", Utc::now().timestamp_millis().to_string());
        let query = {
            let mut serializer = url::form_urlencoded::Serializer::new(String::new());
            for (key, value) in parameters {
                serializer.append_pair(key, &value);
            }
            serializer.finish()
        };
        let mut mac = Hmac::<Sha256>::new_from_slice(credentials.api_secret.as_bytes())
            .map_err(|_| ApiError::new("SIGNATURE_SETUP_FAILED"))?;
        mac.update(query.as_bytes());
        let signature = hex::encode(mac.finalize().into_bytes());
        let mut url = self
            .base
            .join(path)
            .map_err(|_| ApiError::new("BINANCE_URL_INVALID"))?;
        url.set_query(Some(&format!("{query}&signature={signature}")));
        self.execute_json(
            self.http
                .get(url)
                .header("X-MBX-APIKEY", credentials.api_key.as_str()),
        )
        .await
    }

    async fn execute_json<T: DeserializeOwned>(
        &self,
        request: reqwest::RequestBuilder,
    ) -> Result<T, ApiError> {
        let response = request.send().await.map_err(|error| {
            if error.is_timeout() {
                ApiError::new("BINANCE_TIMEOUT")
            } else {
                ApiError::new("BINANCE_NETWORK_ERROR")
            }
        })?;
        let status = response.status();
        let retry_after_secs = response
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(parse_retry_after);
        if response
            .content_length()
            .is_some_and(|length| length > MAX_RESPONSE_BYTES as u64)
        {
            return Err(ApiError::new("BINANCE_RESPONSE_TOO_LARGE"));
        }
        let mut bytes = Vec::new();
        let mut body = response.bytes_stream();
        while let Some(chunk) = body.next().await {
            let chunk = chunk.map_err(|_| ApiError::new("BINANCE_RESPONSE_READ_FAILED"))?;
            if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
                return Err(ApiError::new("BINANCE_RESPONSE_TOO_LARGE"));
            }
            bytes.extend_from_slice(&chunk);
        }
        if status != StatusCode::OK {
            let upstream = serde_json::from_slice::<ErrorEnvelope>(&bytes)
                .ok()
                .map(|error| error.code);
            let code = match (status.as_u16(), upstream) {
                (451, _) => "BINANCE_REGION_RESTRICTED",
                (418, _) => "BINANCE_IP_BANNED",
                (429, _) => "BINANCE_RATE_LIMITED",
                (401 | 403, _) => "BINANCE_CREDENTIALS_REJECTED",
                (_, Some(-1003)) => "BINANCE_RATE_LIMITED",
                (_, Some(-1021)) => "BINANCE_CLOCK_SKEW",
                (_, Some(-1022 | -2014 | -2015)) => "BINANCE_CREDENTIALS_REJECTED",
                (500..=599, _) => "BINANCE_UPSTREAM_ERROR",
                _ => "BINANCE_REQUEST_REJECTED",
            };
            return Err(ApiError {
                code,
                retry_after_secs,
            });
        }
        serde_json::from_slice(&bytes).map_err(|_| ApiError::new("BINANCE_RESPONSE_INVALID"))
    }
}

fn parse_retry_after(value: &str) -> Option<u64> {
    if let Ok(seconds) = value.trim().parse::<u64>() {
        return Some(seconds);
    }
    let deadline = chrono::DateTime::parse_from_rfc2822(value.trim())
        .ok()?
        .with_timezone(&Utc);
    u64::try_from(
        deadline
            .signed_duration_since(Utc::now())
            .num_seconds()
            .max(0),
    )
    .ok()
}

/// Exact decimal parsing without floats. Fails when `value` carries more
/// non-zero fraction digits than `scale` allows.
pub(super) fn parse_decimal_units(value: &str, scale: i64) -> Result<i64, ()> {
    let value = value.trim();
    if value.is_empty() || scale <= 0 {
        return Err(());
    }
    let negative = value.starts_with('-');
    let unsigned = value.strip_prefix(['-', '+']).unwrap_or(value);
    let (whole, fraction) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    if whole.is_empty()
        || !whole.bytes().all(|byte| byte.is_ascii_digit())
        || !fraction.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(());
    }
    let decimals = scale.ilog10() as usize;
    let fraction = fraction.trim_end_matches('0');
    if 10_i64.pow(decimals as u32) != scale || fraction.len() > decimals {
        return Err(());
    }
    let whole = whole.parse::<i64>().map_err(|_| ())?;
    let mut padded = fraction.to_owned();
    padded.extend(std::iter::repeat_n(
        '0',
        decimals.saturating_sub(fraction.len()),
    ));
    let fraction = if padded.is_empty() {
        0
    } else {
        padded.parse::<i64>().map_err(|_| ())?
    };
    let result = whole
        .checked_mul(scale)
        .and_then(|whole| whole.checked_add(fraction))
        .ok_or(())?;
    if negative {
        result.checked_neg().ok_or(())
    } else {
        Ok(result)
    }
}

#[derive(Debug, Clone, Copy)]
pub(super) struct TimeWindow {
    pub start_ms: i64,
    pub end_ms: i64,
}

pub(super) struct FetchedWindow {
    pub transactions: Vec<PayTransaction>,
    pub covered_through_ms: i64,
}

/// Time-partition paging. Binance has no cursor for Pay history, so a full
/// page is split at its midpoint (upper half pushed first, so the lower half
/// is queried next) until every leaf window returns a partial page. Leaves
/// are accepted strictly in time order, so `covered_through_ms` is always a
/// contiguous prefix of the requested range.
pub(super) struct WindowCollector {
    start_ms: i64,
    pending: Vec<TimeWindow>,
    transactions: Vec<PayTransaction>,
    seen: HashSet<String>,
    covered_through_ms: Option<i64>,
}

impl WindowCollector {
    pub(super) fn new(start_ms: i64, end_ms: i64) -> Result<Self, ApiError> {
        if start_ms > end_ms {
            return Err(ApiError::new("BINANCE_POLL_WINDOW_INVALID"));
        }
        Ok(Self {
            start_ms,
            pending: vec![TimeWindow { start_ms, end_ms }],
            transactions: Vec::new(),
            seen: HashSet::new(),
            covered_through_ms: None,
        })
    }

    pub(super) fn next_window(&mut self) -> Option<TimeWindow> {
        self.pending.pop()
    }

    pub(super) fn accept_page(
        &mut self,
        window: TimeWindow,
        page: Vec<PayTransaction>,
    ) -> Result<(), ApiError> {
        if page.iter().any(|transaction| {
            transaction.transaction_time < window.start_ms
                || transaction.transaction_time > window.end_ms
        }) {
            return Err(ApiError::new("BINANCE_RESPONSE_INVALID"));
        }
        if page.len() >= PAGE_LIMIT {
            if window.start_ms == window.end_ms {
                return Err(ApiError {
                    code: "BINANCE_TIMESTAMP_SATURATED",
                    retry_after_secs: Some(60),
                });
            }
            let midpoint = window.start_ms + (window.end_ms - window.start_ms) / 2;
            self.pending.push(TimeWindow {
                start_ms: midpoint + 1,
                end_ms: window.end_ms,
            });
            self.pending.push(TimeWindow {
                start_ms: window.start_ms,
                end_ms: midpoint,
            });
            return Ok(());
        }
        let expected_start = self
            .covered_through_ms
            .map(|value| value + 1)
            .unwrap_or(self.start_ms);
        if window.start_ms != expected_start {
            return Err(ApiError::new("BINANCE_POLL_WINDOW_INVALID"));
        }
        for transaction in page {
            if self
                .seen
                .insert(transaction.transaction_id.trim().to_owned())
            {
                self.transactions.push(transaction);
            }
        }
        self.covered_through_ms = Some(window.end_ms);
        Ok(())
    }

    /// The transactions of the covered prefix in time order. A budget that
    /// ran out before any leaf completed is an error; a partial prefix is not.
    pub(super) fn finish(mut self) -> Result<FetchedWindow, ApiError> {
        let covered_through_ms = self.covered_through_ms.ok_or(ApiError {
            code: "BINANCE_PAGINATION_BUDGET_REACHED",
            retry_after_secs: Some(15),
        })?;
        self.transactions.sort_by(|left, right| {
            left.transaction_time
                .cmp(&right.transaction_time)
                .then_with(|| left.transaction_id.cmp(&right.transaction_id))
        });
        Ok(FetchedWindow {
            transactions: self.transactions,
            covered_through_ms,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, time: i64) -> PayTransaction {
        serde_json::from_value(serde_json::json!({
            "orderId": id, "orderType": "C2C", "transactionId": format!("T{id}"),
            "transactionTime": time, "amount": "1", "currency": "USDT"
        }))
        .unwrap()
    }

    #[test]
    fn decimal_amounts_are_exact() {
        assert_eq!(parse_decimal_units("1", 100), Ok(100));
        assert_eq!(parse_decimal_units("1.50000000", 100), Ok(150));
        assert_eq!(parse_decimal_units("-2.5", 100), Ok(-250));
        assert!(parse_decimal_units("1.005", 100).is_err());
        assert!(parse_decimal_units("1e3", 100).is_err());
    }

    #[test]
    fn identifiers_are_canonical_digits() {
        assert_eq!(
            value_as_identifier(&serde_json::json!("000123")),
            Some("123".into())
        );
        assert_eq!(
            value_as_identifier(&serde_json::json!(42)),
            Some("42".into())
        );
        assert_eq!(value_as_identifier(&serde_json::json!("12a")), None);
        assert_eq!(value_as_identifier(&serde_json::json!("0")), None);
    }

    #[test]
    fn full_pages_split_and_leaves_stay_contiguous() {
        let mut collector = WindowCollector::new(0, 999).unwrap();
        let first = collector.next_window().unwrap();
        let full = (0..PAGE_LIMIT as i64)
            .map(|i| row(&i.to_string(), i))
            .collect();
        collector.accept_page(first, full).unwrap();
        let lower = collector.next_window().unwrap();
        assert_eq!((lower.start_ms, lower.end_ms), (0, 499));
        collector.accept_page(lower, vec![row("1", 10)]).unwrap();
        let upper = collector.next_window().unwrap();
        assert_eq!((upper.start_ms, upper.end_ms), (500, 999));
        collector.accept_page(upper, vec![row("2", 600)]).unwrap();
        let fetched = collector.finish().unwrap();
        assert_eq!(fetched.covered_through_ms, 999);
        assert_eq!(fetched.transactions.len(), 2);
    }

    #[test]
    fn rows_outside_the_window_are_rejected() {
        let mut collector = WindowCollector::new(100, 200).unwrap();
        let window = collector.next_window().unwrap();
        assert!(collector.accept_page(window, vec![row("1", 50)]).is_err());
    }

    #[test]
    fn dangerous_permissions_are_detected() {
        let safe: ApiRestrictions = serde_json::from_value(serde_json::json!({
            "enableReading": true, "enableFixReadOnly": true, "ipRestrict": false
        }))
        .unwrap();
        assert!(!safe.has_dangerous_permissions());
        let unsafe_key: ApiRestrictions = serde_json::from_value(serde_json::json!({
            "enableReading": true, "enableNewFeature": true
        }))
        .unwrap();
        assert!(unsafe_key.has_dangerous_permissions());
    }
}
