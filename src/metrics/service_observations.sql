-- Legacy Share/Gateway reports store a start time and a duration. Direct proxy
-- observations already use completion time. The index also serves old binaries' rows.
CREATE INDEX IF NOT EXISTS idx_llm_service_time ON llm_request_metrics (COALESCE(service_ended_at, timestamp + CASE WHEN usage_state IS NOT NULL AND usage_state != 'pending' THEN MAX(COALESCE(latency_ms, 0), 0) / 1000 ELSE 0 END));

CREATE VIEW IF NOT EXISTS llm_service_observations_v2 AS
SELECT *, COALESCE(service_ended_at, timestamp + CASE WHEN usage_state IS NOT NULL AND usage_state != 'pending' THEN MAX(COALESCE(latency_ms, 0), 0) / 1000 ELSE 0 END) AS service_time,
    CASE
        WHEN terminal_outcome = 'not_inference' THEN 'excluded'
        WHEN proxy_cause IN ('timeout', 'transport_error', 'protocol_error', 'upstream_error') THEN proxy_cause
        WHEN (error_kind = 'concurrency_limited' AND http_status IN (409,429))
             OR stream_status = 'concurrency_limited' THEN 'policy_rejected'
        WHEN failure_code IN ('policy_rejected','upstream_auth','upstream_limit','capacity',
             'timeout','transport_error','protocol_error') THEN failure_code
        WHEN http_status = 504 OR stream_status = 'timeout' OR terminal_outcome = 'timeout'
             OR (error_kind = 'timeout' AND status = 'error') THEN 'timeout'
        WHEN stream_status IN ('transport_error','protocol_error') THEN stream_status
        WHEN http_status BETWEEN 500 AND 599 OR terminal_outcome = 'internal_error' THEN 'service_error'
        WHEN proxy_cause = 'client_error' THEN 'client_error'
        WHEN stream_status IN ('upstream_error','provider_failed','response.failed','transport_failure')
             OR terminal_outcome = 'upstream_error' THEN 'upstream_error'
        WHEN proxy_cause = 'client_cancelled' OR stream_status IN ('client_cancelled','downstream_cancelled','request_cancelled') OR
             failure_code = 'cancelled' THEN 'cancelled'
        WHEN stream_status = 'client_error' OR failure_code = 'client_error' THEN 'client_error'
        WHEN http_status IN (401,403,408,409,429,499) THEN 'unknown'
        WHEN http_status BETWEEN 400 AND 499 OR terminal_outcome = 'client_error' THEN 'client_error'
        WHEN stream_status IN ('incomplete','interrupted','cancelled','canceled','failed','error')
             OR terminal_outcome IN ('interrupted','rate_limited') THEN 'unknown'
        WHEN stream_status IN ('completed','success','response.completed') THEN 'success'
        WHEN stream_started = 0 AND (terminal_outcome = 'success' OR
             (route_type = 'direct' AND status = 'success' AND usage_state IN ('observed','missing','estimated','not_applicable','parse_error'))) THEN 'success'
        WHEN status = 'pending' OR usage_state = 'pending' OR
             (http_status BETWEEN 200 AND 399 AND usage_state IS NULL) THEN 'pending'
        ELSE 'unknown'
    END AS service_reason
FROM llm_request_metrics;
