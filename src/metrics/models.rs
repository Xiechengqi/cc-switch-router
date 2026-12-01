use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::alerting::models::AlertIncident;
use crate::clock_health::ClockHealthStatus;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricsSnapshot {
    pub status: MetricsHealth,
    pub sampled_at: i64,
    pub enabled: bool,
    pub sample_interval_secs: u64,
    pub last_persisted_at: Option<i64>,
    pub clock: ClockHealthStatus,
    pub host: HostMetricsStatus,
    pub router: RouterMetricsStatus,
    pub clients: ClientMetricsSnapshot,
    pub llm: LlmMetricsSnapshot,
    pub alerts: Vec<MetricEvent>,
    pub incidents: Vec<AlertIncident>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MetricsHealth {
    Healthy,
    Warning,
    Critical,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostMetricsInfo {
    pub hostname: Option<String>,
    pub os_name: Option<String>,
    pub os_version: Option<String>,
    pub kernel_version: Option<String>,
    pub arch: String,
    pub cpu_brand: Option<String>,
    pub cpu_cores: usize,
    pub memory_total_bytes: Option<u64>,
    pub disks: Vec<DiskInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskInfo {
    pub name: String,
    pub mount_point: String,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostMetricsStatus {
    pub timestamp: i64,
    pub uptime_secs: Option<u64>,
    pub cpu_percent: Option<f64>,
    pub load_1: Option<f64>,
    pub load_5: Option<f64>,
    pub load_15: Option<f64>,
    pub memory_used_bytes: Option<u64>,
    pub memory_total_bytes: Option<u64>,
    pub memory_available_bytes: Option<u64>,
    pub swap_used_bytes: Option<u64>,
    pub swap_total_bytes: Option<u64>,
    pub disks: Vec<DiskUsage>,
    pub network: NetworkMetricsStatus,
    pub process: ProcessMetricsStatus,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskUsage {
    pub label: String,
    pub mount_point: String,
    pub used_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkMetricsStatus {
    pub rx_bytes_per_sec: Option<f64>,
    pub tx_bytes_per_sec: Option<f64>,
    pub tcp_established: Option<u64>,
    pub tcp_time_wait: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessMetricsStatus {
    pub open_fds: Option<u64>,
    pub max_fds: Option<u64>,
    pub fd_usage_percent: Option<f64>,
    pub threads: Option<u64>,
    pub rss_bytes: Option<u64>,
    pub cpu_percent: Option<f64>,
    pub uptime_secs: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RouterMetricsStatus {
    /// Live ingress counters and retained memory; absent on historical rows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy_request_body: Option<crate::proxy_request_body::BodyMetrics>,
    /// Live-only process counters. Historical metrics rows have no such data.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_route_failover_total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_route_failover_window_count: Option<u64>,
    pub active_routes: u64,
    pub pending_routes: u64,
    pub health_probe_failure_cache: u64,
    pub ssh_active_sessions: u64,
    pub ssh_forward_listeners: u64,
    pub ssh_forward_listener_created_total: u64,
    pub ssh_forward_listener_shutdown_total: u64,
    pub ssh_forward_bind_errors_total: u64,
    pub ssh_forward_accept_errors_total: u64,
    pub ssh_forward_emfile_errors_total: u64,
    pub listener_fd_errors: crate::fd::ListenerFdErrors,
    pub http_connections: crate::http_listener::HttpConnectionStatus,
    pub ssh_pending_channel_opens: u64,
    pub ssh_channel_open_started_total: u64,
    pub ssh_channel_open_succeeded_total: u64,
    pub ssh_channel_open_explicit_failures_total: u64,
    pub ssh_channel_open_timeout_total: u64,
    pub ssh_channel_open_session_errors_total: u64,
    pub ssh_channel_open_cancelled_total: u64,
    pub ssh_active_bridges: u64,
    pub ssh_bridge_created_total: u64,
    pub ssh_bridge_completed_total: u64,
    pub ssh_bridge_cancelled_total: u64,
    pub ssh_bridge_write_stall_total: u64,
    pub ssh_bridge_half_close_idle_total: u64,
    pub ssh_bridge_io_errors_total: u64,
    pub ssh_forward_capacity_rejected_total: u64,
    pub proxy_inflight: u64,
    pub proxy_requests_total: u64,
    pub proxy_upstream_errors_total: u64,
    pub proxy_5xx_total: u64,
    pub share_active_requests: u64,
    pub share_oldest_inflight_age_secs: u64,
    pub share_oldest_progress_age_secs: u64,
    pub share_request_watchdog_forced_release_total: u64,
    pub share_request_manual_release_total: u64,
    pub proxy_request_body_timeout_total: u64,
    pub proxy_response_header_timeout_total: u64,
    pub proxy_downstream_stall_timeout_total: u64,
    pub proxy_request_hard_timeout_total: u64,
    pub proxy_stream_semantic_terminal_total: u64,
    pub proxy_stream_first_event_timeout_total: u64,
    pub proxy_stream_idle_timeout_total: u64,
    pub proxy_stream_parser_overflow_total: u64,
    pub proxy_stream_upstream_errors_total: u64,
    pub health_probe_failures_total: u64,
    pub health_probe_cached_failures_total: u64,
    pub db_errors_total: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientMetricsSnapshot {
    pub timestamp: i64,
    pub total: u64,
    pub monitored: u64,
    pub online: u64,
    pub recovering: u64,
    pub offline: u64,
    pub unknown: u64,
    pub items: Vec<ClientMetricsItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientMetricsItem {
    pub installation_id: String,
    pub client_label: String,
    pub status: String,
    pub monitoring_enabled: bool,
    pub platform: String,
    pub app_version: String,
    pub country_code: Option<String>,
    pub last_heartbeat_at: Option<i64>,
    pub offline_since: Option<i64>,
    pub last_recovered_at: Option<i64>,
    pub offline_episode: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmMetricsSnapshot {
    pub service: ServiceWindow,
    pub rpm: f64,
    pub tpm: f64,
    pub input_tpm: f64,
    pub output_tpm: f64,
    pub inflight: u64,
    pub error_rate: f64,
    pub rate_limit_per_minute: f64,
    pub p95_latency_ms: Option<u64>,
    pub p95_ttft_ms: Option<u64>,
    pub average_ttft_ms: Option<f64>,
    pub average_tps: Option<f64>,
    pub ttft_sample_count: u64,
    pub tps_sample_count: u64,
    pub active_models: u64,
    pub active_shares: u64,
    pub failover_success_rate: Option<f64>,
    pub cache_hit_rate: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricEvent {
    pub id: Option<i64>,
    pub timestamp: i64,
    pub severity: String,
    pub kind: String,
    pub message: String,
    pub details: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricsSeriesResponse {
    pub range: String,
    pub step: String,
    pub clock: Vec<ClockMetricsPoint>,
    pub host: Vec<HostMetricsPoint>,
    pub router: Vec<RouterMetricsPoint>,
    pub clients: Vec<ClientMetricsPoint>,
    pub llm: Vec<LlmMetricsPoint>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockMetricsPoint {
    pub timestamp: i64,
    pub offset_ms: Option<f64>,
    pub uncertainty_ms: Option<f64>,
    pub valid_sources: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostMetricsPoint {
    pub timestamp: i64,
    pub cpu_percent: Option<f64>,
    pub memory_usage_percent: Option<f64>,
    pub disk_usage_percent: Option<f64>,
    pub fd_usage_percent: Option<f64>,
    pub rx_bytes_per_sec: Option<f64>,
    pub tx_bytes_per_sec: Option<f64>,
    pub process_rss_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RouterMetricsPoint {
    pub http_connections: Option<crate::http_listener::HttpConnectionStatus>,
    pub listener_fd_errors: Option<crate::fd::ListenerFdErrors>,
    pub timestamp: i64,
    pub active_routes: u64,
    pub forward_listeners: u64,
    pub proxy_inflight: u64,
    pub proxy_upstream_errors_total: u64,
    pub health_probe_failures_total: u64,
    pub db_errors_total: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientMetricsPoint {
    pub timestamp: i64,
    pub total: u64,
    pub online: u64,
    pub recovering: u64,
    pub offline: u64,
    pub unknown: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmMetricsPoint {
    pub service: ServiceWindow,
    pub timestamp: i64,
    pub rpm: f64,
    pub tpm: f64,
    pub input_tpm: f64,
    pub output_tpm: f64,
    pub error_rate: f64,
    pub rate_limited: u64,
    pub concurrency_limited: u64,
    pub p95_latency_ms: Option<u64>,
    pub p95_ttft_ms: Option<u64>,
    pub average_ttft_ms: Option<f64>,
    pub average_tps: Option<f64>,
    pub ttft_sample_count: u64,
    pub tps_sample_count: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmTopResponse {
    pub range: String,
    pub by: String,
    pub items: Vec<LlmTopItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmTopItem {
    pub service: ServiceWindow,
    pub key: String,
    pub requests: u64,
    pub total_tokens: u64,
    pub errors: u64,
    pub error_rate: f64,
    pub p95_latency_ms: Option<u64>,
    pub average_ttft_ms: Option<f64>,
    pub average_tps: Option<f64>,
    pub ttft_sample_count: u64,
    pub tps_sample_count: u64,
    pub last_request_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearMetricsResponse {
    pub ok: bool,
    pub deleted_rows: HashMap<String, u64>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmReliabilityResponse {
    pub range: String,
    pub total_requests: u64,
    /// Requests whose served model differs from what the caller asked for.
    pub substituted_requests: u64,
    pub substitution_rate: f64,
    /// Fraction of substituted requests that still completed successfully.
    pub substitution_success_rate: Option<f64>,
    pub items: Vec<LlmSubstitutionItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmSubstitutionItem {
    pub requested_model: String,
    pub actual_model: String,
    pub requests: u64,
    pub errors: u64,
    pub error_rate: f64,
}

/// Request-specific observations. Only Router-detected failures which caused the
/// response to end may override a downstream disconnect reported by Server.
#[derive(Debug, Clone, Default)]
pub struct ServiceEvidence {
    pub outcome: Option<String>,
    pub failure_kind: Option<String>,
    pub proxy_cause: Option<String>,
    pub ended_at: Option<i64>,
}

impl ServiceEvidence {
    /// Persist only attributable causes; a generic status-derived machine code cannot
    /// displace a specific cause observed by another reporter for this request.
    pub fn failure_reason(&self) -> Option<&'static str> {
        Some(match self.failure_kind.as_deref()? {
            "tokenswitch_user_concurrency_limit_exceeded"
            | "tokenswitch_share_concurrency_limit_exceeded"
            | "tokenswitch_provider_account_concurrency_limit_exceeded"
            | "tokenswitch_image_concurrency_limit_exceeded"
            | "tokenswitch_free_share_ip_concurrency_limit_exceeded"
            | "quota_exceeded"
            | "user_quota_exceeded"
            | "tokenswitch_user_quota_exceeded"
            | "value_quota_exhausted"
            | "value_quota_busy"
            | "resource_policy_required"
            | "tokenswitch_user_identity_required" => "policy_rejected",
            "upstream_auth_rejected" | "upstream_auth_failed" => "upstream_auth",
            "upstream_rate_limit"
            | "upstream_rate_limited"
            | "tokenswitch_upstream_rate_limited"
            | "usage_limit_reached"
            | "credit_balance_exhausted" => "upstream_limit",
            "memory_capacity"
            | "tokenswitch_upstream_capacity_shed"
            | "tokenswitch_request_memory_exhausted" => "capacity",
            "downstream_cancelled" | "client_cancelled" | "request_cancelled" => "cancelled",
            "tokenswitch_invalid_request" | "tokenswitch_user_auth_failed" => "client_error",
            "timeout" | "tokenswitch_timeout" => "timeout",
            "transport_error" => "transport_error",
            "protocol_error" => "protocol_error",
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceWindow {
    pub succeeded: u64,
    pub failed: u64,
    pub cancelled: u64,
    pub rejected: u64,
    pub pending: u64,
    pub unknown: u64,
    pub error_rate: Option<f64>,
    pub reasons: std::collections::BTreeMap<String, u64>,
    pub last_success_at: Option<i64>,
    pub last_failure_at: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct LlmRequestMetric {
    pub evidence: ServiceEvidence,
    pub timestamp: i64,
    pub request_id: Option<String>,
    pub route_type: String,
    /// Stable external capacity principal. External capacity writers use the
    /// registered Gateway ID; retired email-bound identities are not stored.
    pub gateway_id: Option<String>,
    pub share_id: Option<String>,
    pub subdomain: Option<String>,
    pub app_type: Option<String>,
    pub provider: Option<String>,
    pub requested_model: Option<String>,
    pub actual_model: Option<String>,
    pub status: String,
    pub error_kind: Option<String>,
    pub http_status: Option<u16>,
    pub latency_ms: Option<u64>,
    pub ttft_ms: Option<u64>,
    pub stream_started: bool,
    pub stream_completed: bool,
    pub usage_state: Option<String>,
    pub stream_status: Option<String>,
    pub usage_revision: u64,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
    pub cache_read_tokens: Option<u64>,
    pub cache_write_tokens: Option<u64>,
    pub reasoning_tokens: Option<u64>,
    pub estimated_cost_usd: Option<f64>,
}

impl LlmRequestMetric {
    pub fn evidence_rank(&self) -> u8 {
        if self.evidence.outcome.as_deref() == Some("not_inference") {
            return 0;
        }
        let stream = self.stream_status.as_deref().unwrap_or("");
        let http = self.http_status.unwrap_or(0);
        let success_http = http == 0 || (200..300).contains(&http);
        let ambiguous_http = matches!(http, 401 | 403 | 408 | 409 | 429 | 499);
        let definite = self.evidence.proxy_cause.is_some()
            || self.evidence.failure_reason().is_some()
            || matches!(
                stream,
                "client_cancelled"
                    | "downstream_cancelled"
                    | "request_cancelled"
                    | "timeout"
                    | "protocol_error"
                    | "transport_error"
                    | "transport_failure"
                    | "provider_failed"
                    | "upstream_error"
                    | "response.failed"
                    | "client_error"
            )
            || (success_http && matches!(stream, "completed" | "success" | "response.completed"))
            || matches!(
                self.evidence.outcome.as_deref(),
                Some("timeout" | "internal_error" | "upstream_error")
            )
            || ((400..600).contains(&http) && !ambiguous_http)
            || self.error_kind.as_deref() == Some("concurrency_limited");
        let reported_success = self.route_type == "direct"
            && success_http
            && !self.stream_started
            && self.status == "success"
            && (stream.is_empty() || stream == "completed")
            && self.usage_state.is_some()
            && self.usage_state.as_deref() != Some("pending");
        if definite || reported_success {
            if self.evidence.outcome.is_some() {
                return 4;
            }
            return if self.usage_state.is_some() && self.route_type == "direct" {
                3
            } else {
                2
            };
        }
        if self.evidence.outcome.is_some() {
            return 1;
        }
        if self.status == "pending"
            || self.usage_state.as_deref() == Some("pending")
            || (self.usage_state.is_none()
                && stream.is_empty()
                && self.http_status.is_some_and(|c| c < 400))
        {
            return 0;
        }
        1
    }
}

#[derive(Debug, Deserialize)]
pub struct MetricsRangeQuery {
    pub incident: Option<String>,
    pub range: Option<String>,
    pub step: Option<String>,
    #[serde(rename = "groupBy")]
    pub group_by: Option<String>,
    pub by: Option<String>,
    pub limit: Option<usize>,
}
