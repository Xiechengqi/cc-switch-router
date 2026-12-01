//! Control-plane RPC client: server → installation.
//!
//! The dashboard is allowed to *request* share-settings changes, but the
//! tokenswitch-client installation remains the single source of truth for its own config.
//! Rather than wait for the client to poll the pending-edit queue and re-sync
//! (slow, and lossy if the client applies a patch only partially), the server
//! calls the client's local `/_ctl/apply_share_settings` API synchronously over
//! the existing reverse SSH forward and lets the client apply + report back the
//! authoritative result. The server never mutates the returned descriptor; it
//! only validates it (see `store::apply_share_edit_directly`).
//!
//! Auth is a per-installation symmetric secret (issued at registration),
//! HMAC-SHA256 over a canonical string. This is independent of the client's
//! Ed25519 keypair and does not require the server to hold any private key.

use base64::Engine;
use futures_util::StreamExt;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::time::Duration;

use crate::models::{ShareDescriptor, ShareSettingsPatch};

type HmacSha256 = Hmac<Sha256>;

const APPLY_SHARE_SETTINGS_PATH: &str = "/_ctl/apply_share_settings";
const REFRESH_SHARE_USAGE_PATH: &str = "/_ctl/refresh_share_usage";
const PREVIEW_ACCOUNT_RESET_PATH: &str = "/_ctl/preview_account_reset";
const VERIFY_SHARE_ACCOUNT_RECOVERY_PATH: &str = "/_ctl/verify_share_account_recovery";
const PREPARE_CLIENT_SUBDOMAIN_ADOPTION_PATH: &str = "/_ctl/client-subdomain-adoption/prepare";
const COMMIT_CLIENT_SUBDOMAIN_ADOPTION_PATH: &str = "/_ctl/client-subdomain-adoption/commit";
const ABORT_CLIENT_SUBDOMAIN_ADOPTION_PATH: &str = "/_ctl/client-subdomain-adoption/abort";
const CLIENT_LOG_TAIL_PATH: &str = "/_ctl/logs/tail";
const CTL_TIMEOUT: Duration = Duration::from_secs(3);
const CLIENT_LOG_RESPONSE_MAX_BYTES: usize = 256 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ApplyShareSettingsBody<'a> {
    share_id: &'a str,
    patch: &'a ShareSettingsPatch,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApplyShareSettingsReply {
    #[serde(default)]
    ok: bool,
    share: Option<ShareDescriptor>,
    #[serde(default)]
    settings_receipt: Option<crate::models::ShareSettingsReceipt>,
    #[serde(flatten)]
    quota_result: QuotaConversionResult,
}
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaConversionResult {
    #[serde(default)]
    pub quota_conversions: Vec<serde_json::Value>,
    #[serde(default)]
    pub value_quota_statuses: Vec<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct ControlErrorReply {
    error: Option<String>,
    code: Option<String>,
    retryable: Option<bool>,
    details: Option<ControlErrorDetails>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ControlErrorDetails {
    current_config_revision: Option<u64>,
    current_share: Option<ShareDescriptor>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RefreshShareUsageBody<'a> {
    share_id: &'a str,
    app: Option<&'a str>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerifyShareAccountRecoveryBody<'a> {
    share_id: &'a str,
    app: &'a str,
    expected_provider_id: &'a str,
    timeout_ms: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyShareAccountRecoveryReply {
    #[serde(default)]
    pub ok: bool,
    pub outcome: String,
    pub provider_id: String,
    pub previous_until: Option<i64>,
    pub current_until: Option<i64>,
    pub upstream_status: Option<u16>,
    pub message: String,
    pub tested_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PrepareClientSubdomainAdoptionBody<'a> {
    takeover_id: &'a str,
    from_subdomain: &'a str,
    to_subdomain: &'a str,
    activate_at_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ClientSubdomainAdoptionIdBody<'a> {
    takeover_id: &'a str,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientSubdomainAdoptionReply {
    #[serde(default)]
    pub ok: bool,
    pub takeover_id: String,
    pub status: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AbortClientSubdomainAdoptionReply {
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    aborted: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshShareUsageItem {
    pub app: String,
    pub provider_id: Option<String>,
    pub provider_name: Option<String>,
    pub auth_provider: Option<String>,
    #[serde(default)]
    pub refreshed: bool,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshShareUsageReply {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub refreshed: Vec<RefreshShareUsageItem>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientLogTailReply {
    #[serde(default)]
    pub ok: bool,
    pub lines: usize,
    pub truncated: bool,
    pub content: String,
}

/// Why a control RPC did not produce an authoritative result. The caller maps
/// `Unreachable`/`Timeout` to the async fallback (pending edit + SSE) and maps
/// `Rejected`/`Malformed` to a hard error surfaced to the dashboard.
#[derive(Debug)]
pub enum CtlError {
    /// Could not establish a connection to the client's tunnel backend.
    Unreachable(String),
    /// Connected but the client did not answer within the deadline.
    Timeout,
    /// Client answered with a non-success HTTP status.
    Rejected {
        status: u16,
        body: String,
        message: Option<String>,
        code: Option<String>,
        retryable: Option<bool>,
        current_config_revision: Option<u64>,
        current_share: Option<Box<ShareDescriptor>>,
    },
    /// Client answered 2xx but the payload was missing/!ok/unparseable.
    Malformed(String),
}

impl std::fmt::Display for CtlError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CtlError::Unreachable(msg) => write!(f, "control client unreachable: {msg}"),
            CtlError::Timeout => write!(f, "control client timed out"),
            CtlError::Rejected { status, body, .. } => {
                write!(f, "control client rejected ({status}): {body}")
            }
            CtlError::Malformed(msg) => write!(f, "control client malformed reply: {msg}"),
        }
    }
}

/// Market control paths report a non-success status as `Malformed` with this
/// prefix; `CtlError::http_status` reads it back.
const MARKET_HTTP_STATUS_PREFIX: &str = "Client returned HTTP ";

impl CtlError {
    /// The Client's HTTP status, for `Rejected` replies and for the market
    /// control paths, which carry it in a `Malformed` message.
    pub fn http_status(&self) -> Option<u16> {
        match self {
            Self::Rejected { status, .. } => Some(*status),
            Self::Malformed(message) => message
                .strip_prefix(MARKET_HTTP_STATUS_PREFIX)?
                .parse()
                .ok(),
            _ => None,
        }
    }

    /// True when the failure is a transport problem (offline/timeout) and the
    /// caller should fall back to the async pending-edit path rather than
    /// failing the dashboard request.
    pub fn is_transport(&self) -> bool {
        matches!(self, CtlError::Unreachable(_) | CtlError::Timeout)
    }

    pub fn error_code(&self) -> Option<&str> {
        match self {
            Self::Rejected { code, .. } => code.as_deref(),
            _ => None,
        }
    }

    pub fn retryable(&self) -> bool {
        matches!(
            self,
            Self::Rejected {
                retryable: Some(true),
                ..
            }
        )
    }

    pub fn current_config_revision(&self) -> Option<u64> {
        match self {
            Self::Rejected {
                current_config_revision,
                ..
            } => *current_config_revision,
            _ => None,
        }
    }

    pub fn current_share(&self) -> Option<&ShareDescriptor> {
        match self {
            Self::Rejected { current_share, .. } => current_share.as_deref(),
            _ => None,
        }
    }

    pub fn client_message(&self) -> String {
        match self {
            Self::Rejected { body, message, .. } => message.clone().unwrap_or_else(|| body.clone()),
            _ => self.to_string(),
        }
    }
}

/// Canonical string signed by both sides:
/// `METHOD\nPATH\n<body>\n<timestamp_ms>\n<nonce>`
fn signature(path: &str, secret: &str, body: &str, timestamp_ms: i64, nonce: &str) -> String {
    signature_for_method("POST", path, secret, body.as_bytes(), timestamp_ms, nonce)
}

fn signature_for_method(
    method: &str,
    path: &str,
    secret: &str,
    body: &[u8],
    timestamp_ms: i64,
    nonce: &str,
) -> String {
    base64::engine::general_purpose::STANDARD.encode(signature_bytes_for_method(
        method,
        path,
        secret,
        body,
        timestamp_ms,
        nonce,
    ))
}

fn signature_bytes_for_method(
    method: &str,
    path: &str,
    secret: &str,
    body: &[u8],
    timestamp_ms: i64,
    nonce: &str,
) -> Vec<u8> {
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts keys of any size");
    mac.update(method.as_bytes());
    mac.update(b"\n");
    mac.update(path.as_bytes());
    mac.update(b"\n");
    mac.update(body);
    mac.update(b"\n");
    mac.update(timestamp_ms.to_string().as_bytes());
    mac.update(b"\n");
    mac.update(nonce.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

pub(crate) fn verify_control_request_signature(
    method: &str,
    path: &str,
    control_secret: &str,
    body: &[u8],
    timestamp_ms: i64,
    nonce: &str,
    provided_signature: &str,
    now_ms: i64,
) -> bool {
    const SIGNATURE_WINDOW_MS: i64 = 5 * 60 * 1_000;
    if nonce.trim().is_empty() || now_ms.abs_diff(timestamp_ms) > SIGNATURE_WINDOW_MS as u64 {
        return false;
    }
    let Ok(provided) = base64::engine::general_purpose::STANDARD.decode(provided_signature) else {
        return false;
    };
    let expected =
        signature_bytes_for_method(method, path, control_secret, body, timestamp_ms, nonce);
    constant_time_eq(&expected, &provided)
}

pub(crate) fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    let mut difference = left.len() ^ right.len();
    let compared_len = left.len().max(right.len());
    for index in 0..compared_len {
        let left_byte = left.get(index).copied().unwrap_or_default();
        let right_byte = right.get(index).copied().unwrap_or_default();
        difference |= usize::from(left_byte ^ right_byte);
    }
    difference == 0
}

pub(crate) fn authorize_control_request(
    request: reqwest::RequestBuilder,
    method: &str,
    path: &str,
    installation_id: &str,
    control_secret: &str,
    body: &[u8],
) -> reqwest::RequestBuilder {
    let timestamp_ms = chrono::Utc::now().timestamp_millis();
    let nonce = uuid::Uuid::new_v4().to_string();
    let signature = signature_for_method(method, path, control_secret, body, timestamp_ms, &nonce);
    request
        .header("x-ctl-installation-id", installation_id)
        .header("x-ctl-timestamp-ms", timestamp_ms.to_string())
        .header("x-ctl-nonce", nonce)
        .header("x-ctl-signature", signature)
}

pub(crate) async fn post_control<T: serde::de::DeserializeOwned>(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    path: &str,
    body: String,
) -> Result<T, CtlError> {
    post_control_with_timeout(
        backend,
        installation_id,
        control_secret,
        path,
        body,
        CTL_TIMEOUT,
    )
    .await
}

pub async fn preview_account_reset(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    share_id: &str,
    expected_config_revision: u64,
    policies: &std::collections::BTreeMap<String, crate::models::ShareUserPolicy>,
) -> Result<serde_json::Value, CtlError> {
    post_control(backend, installation_id, control_secret, PREVIEW_ACCOUNT_RESET_PATH,
        serde_json::json!({"shareId":share_id,"expectedConfigRevision":expected_config_revision,"policies":policies}).to_string()).await
}
pub async fn preview_value_quota(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    share_id: &str,
    expected_config_revision: u64,
    policies: &std::collections::BTreeMap<String, crate::models::ShareUserPolicy>,
) -> Result<serde_json::Value, CtlError> {
    post_control(backend,installation_id,control_secret,"/_ctl/preview_value_quota",
        serde_json::json!({"shareId":share_id,"expectedConfigRevision":expected_config_revision,"policies":policies}).to_string()).await
}
pub async fn prepare_quota_history(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    share_id: &str,
    expected_config_revision: u64,
    emails: &[String],
    restart: bool,
) -> Result<serde_json::Value, CtlError> {
    post_control(backend,installation_id,control_secret,"/_ctl/prepare_quota_history",
        serde_json::json!({"shareId":share_id,"expectedConfigRevision":expected_config_revision,"emails":emails,"restart":restart}).to_string()).await
}

pub async fn edit_value_usage(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    share_id: &str,
    expected_config_revision: u64,
    actor: &str,
    edits: &std::collections::BTreeMap<String, crate::share_value_pricing::ValueUsageEdit>,
) -> Result<serde_json::Value, CtlError> {
    post_control(backend,installation_id,control_secret,"/_ctl/edit_value_usage",
        serde_json::json!({"shareId":share_id,"expectedConfigRevision":expected_config_revision,"actor":actor,"edits":edits}).to_string()).await
}

pub(crate) async fn post_control_with_timeout<T: serde::de::DeserializeOwned>(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    path: &str,
    body: String,
    timeout: Duration,
) -> Result<T, CtlError> {
    let timestamp_ms = chrono::Utc::now().timestamp_millis();
    let nonce = uuid::Uuid::new_v4().to_string();
    let sig = signature(path, control_secret, &body, timestamp_ms, &nonce);

    let client = reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|e| CtlError::Unreachable(format!("build http client failed: {e}")))?;

    let url = format!("http://{backend}{path}");
    let resp = client
        .post(&url)
        .header("content-type", "application/json")
        .header("x-ctl-installation-id", installation_id)
        .header("x-ctl-timestamp-ms", timestamp_ms.to_string())
        .header("x-ctl-nonce", &nonce)
        .header("x-ctl-signature", sig)
        .body(body)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                CtlError::Timeout
            } else {
                CtlError::Unreachable(e.to_string())
            }
        })?;

    let status = resp.status();
    if path.starts_with("/_ctl/market/") {
        if !status.is_success() {
            return Err(CtlError::Malformed(format!(
                "{MARKET_HTTP_STATUS_PREFIX}{}",
                status.as_u16()
            )));
        }
        let body = read_bounded_body(resp, 512 * 1024)
            .await
            .map_err(CtlError::Malformed)?;
        return serde_json::from_slice(&body).map_err(|e| CtlError::Malformed(e.to_string()));
    }
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        let structured = serde_json::from_str::<ControlErrorReply>(&body).ok();
        let current_config_revision = structured
            .as_ref()
            .and_then(|reply| reply.details.as_ref())
            .and_then(|details| details.current_config_revision);
        let current_share = structured
            .as_ref()
            .and_then(|reply| reply.details.as_ref())
            .and_then(|details| details.current_share.clone())
            .map(Box::new);
        return Err(CtlError::Rejected {
            status: status.as_u16(),
            body: body
                .chars()
                .take(
                    if structured.as_ref().and_then(|reply| reply.code.as_deref())
                        == Some("QUOTA_CYCLE_CONFLICT")
                    {
                        8192
                    } else {
                        500
                    },
                )
                .collect(),
            message: structured.as_ref().and_then(|reply| reply.error.clone()),
            code: structured.as_ref().and_then(|reply| reply.code.clone()),
            retryable: structured.as_ref().and_then(|reply| reply.retryable),
            current_config_revision,
            current_share,
        });
    }
    resp.json()
        .await
        .map_err(|e| CtlError::Malformed(e.to_string()))
}

pub(crate) async fn read_bounded_body(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, String> {
    let oversized = || format!("response exceeds {limit} bytes");
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err(oversized());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if chunk.len() > limit - bytes.len() {
            return Err(oversized());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub async fn verify_share_account_recovery(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    share_id: &str,
    app: &str,
    expected_provider_id: &str,
) -> Result<VerifyShareAccountRecoveryReply, CtlError> {
    let timeout_ms = 30_000;
    let body = serde_json::to_string(&VerifyShareAccountRecoveryBody {
        share_id,
        app,
        expected_provider_id,
        timeout_ms,
    })
    .map_err(|error| CtlError::Malformed(format!("serialize control body failed: {error}")))?;
    post_control_with_timeout(
        backend,
        installation_id,
        control_secret,
        VERIFY_SHARE_ACCOUNT_RECOVERY_PATH,
        body,
        Duration::from_secs(35),
    )
    .await
}

/// Synchronously ask the installation behind `backend` (a `host:port` tunnel
/// target) to apply `patch` to `share_id`, returning the descriptor the client
/// actually wrote. `backend` comes from `RouteEntry::route_target()`.
pub async fn apply_share_settings(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    share_id: &str,
    patch: &ShareSettingsPatch,
) -> Result<
    (
        ShareDescriptor,
        Option<crate::models::ShareSettingsReceipt>,
        QuotaConversionResult,
    ),
    CtlError,
> {
    let body = serde_json::to_string(&ApplyShareSettingsBody { share_id, patch })
        .map_err(|e| CtlError::Malformed(format!("serialize control body failed: {e}")))?;
    let reply: ApplyShareSettingsReply = post_control(
        backend,
        installation_id,
        control_secret,
        APPLY_SHARE_SETTINGS_PATH,
        body,
    )
    .await?;
    if !reply.ok {
        return Err(CtlError::Malformed("client replied ok=false".into()));
    }
    let share = reply
        .share
        .ok_or_else(|| CtlError::Malformed("client reply missing share".into()))?;
    Ok((share, reply.settings_receipt, reply.quota_result))
}

pub async fn refresh_share_usage(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    share_id: &str,
    app: Option<&str>,
) -> Result<RefreshShareUsageReply, CtlError> {
    let body = serde_json::to_string(&RefreshShareUsageBody { share_id, app })
        .map_err(|e| CtlError::Malformed(format!("serialize control body failed: {e}")))?;
    let reply: RefreshShareUsageReply = post_control(
        backend,
        installation_id,
        control_secret,
        REFRESH_SHARE_USAGE_PATH,
        body,
    )
    .await?;
    if !reply.ok {
        return Err(CtlError::Malformed("client replied ok=false".into()));
    }
    Ok(reply)
}

pub async fn prepare_client_subdomain_adoption(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    takeover_id: &str,
    from_subdomain: &str,
    to_subdomain: &str,
    activate_at_ms: i64,
) -> Result<ClientSubdomainAdoptionReply, CtlError> {
    let body = serde_json::to_string(&PrepareClientSubdomainAdoptionBody {
        takeover_id,
        from_subdomain,
        to_subdomain,
        activate_at_ms,
    })
    .map_err(|error| CtlError::Malformed(format!("serialize control body failed: {error}")))?;
    let reply: ClientSubdomainAdoptionReply = post_control(
        backend,
        installation_id,
        control_secret,
        PREPARE_CLIENT_SUBDOMAIN_ADOPTION_PATH,
        body,
    )
    .await?;
    if !reply.ok
        || reply.takeover_id != takeover_id
        || !matches!(reply.status.as_str(), "prepared" | "committed")
    {
        return Err(CtlError::Malformed(
            "Client subdomain adoption prepare was not acknowledged".into(),
        ));
    }
    Ok(reply)
}

pub async fn commit_client_subdomain_adoption(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    takeover_id: &str,
) -> Result<ClientSubdomainAdoptionReply, CtlError> {
    let body = serde_json::to_string(&ClientSubdomainAdoptionIdBody { takeover_id })
        .map_err(|error| CtlError::Malformed(format!("serialize control body failed: {error}")))?;
    let reply: ClientSubdomainAdoptionReply = post_control(
        backend,
        installation_id,
        control_secret,
        COMMIT_CLIENT_SUBDOMAIN_ADOPTION_PATH,
        body,
    )
    .await?;
    if !reply.ok || reply.takeover_id != takeover_id || reply.status != "committed" {
        return Err(CtlError::Malformed(
            "Client subdomain adoption commit was not acknowledged".into(),
        ));
    }
    Ok(reply)
}

pub async fn abort_client_subdomain_adoption(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    takeover_id: &str,
) -> Result<bool, CtlError> {
    let body = serde_json::to_string(&ClientSubdomainAdoptionIdBody { takeover_id })
        .map_err(|error| CtlError::Malformed(format!("serialize control body failed: {error}")))?;
    let reply: AbortClientSubdomainAdoptionReply = post_control(
        backend,
        installation_id,
        control_secret,
        ABORT_CLIENT_SUBDOMAIN_ADOPTION_PATH,
        body,
    )
    .await?;
    if !reply.ok {
        return Err(CtlError::Malformed(
            "Client subdomain adoption abort was not acknowledged".into(),
        ));
    }
    Ok(reply.aborted)
}

pub async fn fetch_client_log_tail(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    lines: usize,
) -> Result<ClientLogTailReply, CtlError> {
    let path = format!("{CLIENT_LOG_TAIL_PATH}?lines={}", lines.clamp(1, 100));
    let client = reqwest::Client::builder()
        .timeout(CTL_TIMEOUT)
        .build()
        .map_err(|error| CtlError::Unreachable(format!("build http client failed: {error}")))?;
    let request = authorize_control_request(
        client.get(format!("http://{backend}{path}")),
        "GET",
        &path,
        installation_id,
        control_secret,
        &[],
    );
    let response = request.send().await.map_err(|error| {
        if error.is_timeout() {
            CtlError::Timeout
        } else {
            CtlError::Unreachable(error.to_string())
        }
    })?;
    let status = response.status();
    let body = read_bounded_client_log_body(response).await?;
    if !status.is_success() {
        let structured = serde_json::from_slice::<ControlErrorReply>(&body).ok();
        return Err(CtlError::Rejected {
            status: status.as_u16(),
            body: String::from_utf8_lossy(&body).chars().take(500).collect(),
            message: structured.as_ref().and_then(|reply| reply.error.clone()),
            code: structured.as_ref().and_then(|reply| reply.code.clone()),
            retryable: structured.as_ref().and_then(|reply| reply.retryable),
            current_config_revision: None,
            current_share: None,
        });
    }
    let reply = serde_json::from_slice::<ClientLogTailReply>(&body)
        .map_err(|error| CtlError::Malformed(error.to_string()))?;
    if !reply.ok {
        return Err(CtlError::Malformed("client replied ok=false".into()));
    }
    Ok(reply)
}

async fn read_bounded_client_log_body(response: reqwest::Response) -> Result<Vec<u8>, CtlError> {
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| {
            if error.is_timeout() {
                CtlError::Timeout
            } else {
                CtlError::Unreachable(error.to_string())
            }
        })?;
        if body.len().saturating_add(chunk.len()) > CLIENT_LOG_RESPONSE_MAX_BYTES {
            return Err(CtlError::Malformed(format!(
                "Client log response exceeds {CLIENT_LOG_RESPONSE_MAX_BYTES} bytes"
            )));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_is_stable_and_key_sensitive() {
        let body = r#"{"shareId":"s1","patch":{"ownerEmail":"a@b.com"}}"#;
        let a = signature(
            APPLY_SHARE_SETTINGS_PATH,
            "secret-1",
            body,
            1700000000000,
            "nonce-1",
        );
        let b = signature(
            APPLY_SHARE_SETTINGS_PATH,
            "secret-1",
            body,
            1700000000000,
            "nonce-1",
        );
        assert_eq!(a, b, "same inputs must produce same signature");
        let c = signature(
            APPLY_SHARE_SETTINGS_PATH,
            "secret-2",
            body,
            1700000000000,
            "nonce-1",
        );
        assert_ne!(a, c, "different secret must change signature");
        let d = signature(
            APPLY_SHARE_SETTINGS_PATH,
            "secret-1",
            body,
            1700000000001,
            "nonce-1",
        );
        assert_ne!(a, d, "different timestamp must change signature");
        let e = signature(
            APPLY_SHARE_SETTINGS_PATH,
            "secret-1",
            body,
            1700000000000,
            "nonce-2",
        );
        assert_ne!(a, e, "different nonce must change signature");
        let f = signature(
            REFRESH_SHARE_USAGE_PATH,
            "secret-1",
            body,
            1700000000000,
            "nonce-1",
        );
        assert_ne!(a, f, "different path must change signature");

        let get = signature_for_method(
            "GET",
            APPLY_SHARE_SETTINGS_PATH,
            "secret-1",
            body.as_bytes(),
            1700000000000,
            "nonce-1",
        );
        assert_ne!(a, get, "different method must change signature");
    }

    #[test]
    fn authorized_get_binds_method_path_and_query() {
        let request = authorize_control_request(
            reqwest::Client::new().get("http://127.0.0.1/internal?shareId=share-a"),
            "GET",
            "/internal?shareId=share-a",
            "inst-a",
            "secret-a",
            &[],
        )
        .build()
        .unwrap();
        let timestamp_ms = request.headers()["x-ctl-timestamp-ms"]
            .to_str()
            .unwrap()
            .parse::<i64>()
            .unwrap();
        let nonce = request.headers()["x-ctl-nonce"].to_str().unwrap();
        let expected = signature_for_method(
            "GET",
            "/internal?shareId=share-a",
            "secret-a",
            &[],
            timestamp_ms,
            nonce,
        );

        assert_eq!(request.headers()["x-ctl-installation-id"], "inst-a");
        assert_eq!(request.headers()["x-ctl-signature"], expected);
        assert_ne!(
            expected,
            signature_for_method(
                "GET",
                "/internal?shareId=share-b",
                "secret-a",
                &[],
                timestamp_ms,
                nonce,
            )
        );
    }

    #[test]
    fn log_line_limit_is_part_of_control_signature() {
        let signature_10 = signature_for_method(
            "GET",
            "/_ctl/logs/tail?lines=10",
            "secret-a",
            &[],
            1_700_000_000_000,
            "nonce-a",
        );
        let signature_100 = signature_for_method(
            "GET",
            "/_ctl/logs/tail?lines=100",
            "secret-a",
            &[],
            1_700_000_000_000,
            "nonce-a",
        );
        assert_ne!(signature_10, signature_100);
    }

    #[test]
    fn verifier_rejects_tampering_and_stale_requests() {
        let now_ms = 1_700_000_000_000;
        let signature = signature_for_method(
            "GET",
            "/_share-router/request-logs?shareId=share-a",
            "secret-a",
            &[],
            now_ms,
            "nonce-a",
        );
        assert!(verify_control_request_signature(
            "GET",
            "/_share-router/request-logs?shareId=share-a",
            "secret-a",
            &[],
            now_ms,
            "nonce-a",
            &signature,
            now_ms,
        ));
        assert!(!verify_control_request_signature(
            "GET",
            "/_share-router/request-logs?shareId=share-b",
            "secret-a",
            &[],
            now_ms,
            "nonce-a",
            &signature,
            now_ms,
        ));
        assert!(!verify_control_request_signature(
            "GET",
            "/_share-router/request-logs?shareId=share-a",
            "secret-a",
            &[],
            now_ms,
            "nonce-a",
            &signature,
            now_ms + 5 * 60 * 1_000 + 1,
        ));
    }

    #[test]
    fn constant_time_comparison_rejects_length_and_content_changes() {
        assert!(constant_time_eq(b"same-value", b"same-value"));
        assert!(!constant_time_eq(b"same-value", b"same-valuE"));
        assert!(!constant_time_eq(b"same-value", b"same-value-longer"));
    }

    #[test]
    fn transport_errors_fall_back_others_do_not() {
        assert!(CtlError::Timeout.is_transport());
        assert!(CtlError::Unreachable("x".into()).is_transport());
        assert!(
            !CtlError::Rejected {
                status: 422,
                body: "x".into(),
                message: None,
                code: None,
                retryable: Some(false),
                current_config_revision: None,
                current_share: None,
            }
            .is_transport()
        );
        assert!(!CtlError::Malformed("x".into()).is_transport());
    }

    #[test]
    fn rejected_client_message_survives_a_truncated_structured_body() {
        let error = CtlError::Rejected {
            status: 409,
            body: "{\"error\":\"truncated".into(),
            message: Some("authoritative revision conflict".into()),
            code: Some("tokenswitch_share_revision_conflict".into()),
            retryable: Some(true),
            current_config_revision: None,
            current_share: None,
        };

        assert_eq!(error.client_message(), "authoritative revision conflict");
    }
}

pub async fn preview_share_capabilities(
    backend: &str,
    installation_id: &str,
    control_secret: &str,
    input: serde_json::Value,
) -> Result<serde_json::Value, CtlError> {
    post_control(
        backend,
        installation_id,
        control_secret,
        "/_ctl/preview_share_capabilities",
        input.to_string(),
    )
    .await
}
