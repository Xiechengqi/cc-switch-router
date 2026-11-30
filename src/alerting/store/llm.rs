use super::*;
use crate::alerting::models::MetricsSample;

pub(super) const FINGERPRINT: &str = "llm_error_rate:router:router:v2";
const WARNING: &str = "llm_service_warning_30s";
const CRITICAL: &str = "llm_service_critical_30s";
const RECOVERY: &str = "llm_service_recovery_60s";

pub(super) fn reconcile(
    tx: &Transaction<'_>,
    sample: &MetricsSample,
    now: i64,
    repeat: i64,
    policy: &AlertDeliveryPolicy,
) -> Result<Option<AlertTransition>, AppError> {
    if let Some(old) = load_active_incident_by_fingerprint_tx(tx, "llm_error_rate:router:router")? {
        let mut silent = policy.clone();
        silent.enabled = false;
        resolve_incident_tx(
            tx,
            &old,
            None,
            "Alert rule replaced",
            serde_json::json!({"reason":"rule_replaced"}),
            now,
            &silent,
        )?;
    }
    let active = load_active_incident_by_fingerprint_tx(tx, FINGERPRINT)?;
    let window = sample.snapshot.as_ref().map(|s| &s.service);
    let last_failure = active
        .as_ref()
        .and_then(|i| i.details["lastFailureAt"].as_i64())
        .max(window.and_then(|w| w.last_failure_at));
    let rate = window.and_then(|w| w.error_rate);
    let max_gap = sample.max_gap_secs();
    let failed = window.map_or(0, |w| w.failed);
    let warning = failed >= 3 && rate.is_some_and(|r| r >= 0.10);
    let critical = failed >= 5 && rate.is_some_and(|r| r >= 0.25);
    let warn_ready = warning && sustained(tx, WARNING, now, 30, max_gap)?;
    let critical_ready = critical && sustained(tx, CRITICAL, now, 30, max_gap)?;
    let mut facts = serde_json::json!({"ruleVersion":2, "windowSeconds":300, "sampleAt":now,
        "rpm":sample.snapshot.as_ref().map(|s| s.rpm), "service":window, "lastFailureAt":last_failure});
    if warn_ready || (warning && active.is_some()) {
        let severity =
            if critical_ready || active.as_ref().is_some_and(|i| i.severity == "critical") {
                "critical"
            } else {
                "warning"
            };
        return observe_condition_tx(
            tx,
            &AlertCondition {
                fingerprint: FINGERPRINT.into(),
                scope: "metrics".into(),
                kind: "llm_error_rate".into(),
                entity_kind: "router".into(),
                entity_id: Some("router".into()),
                severity: severity.into(),
                title: "LLM service failure rate elevated".into(),
                message: "LLM service failure rate elevated".into(),
                details: facts,
            },
            now,
            repeat,
            policy,
        );
    }
    let Some(incident) = active else {
        return Ok(None);
    };
    let recovery = rate.is_some_and(|r| r < 0.05)
        && window
            .and_then(|w| w.last_success_at)
            .is_some_and(|s| s > last_failure.unwrap_or(incident.started_at));
    if recovery && sustained(tx, RECOVERY, now, 60, max_gap)? {
        facts["reason"] = "condition_cleared".into();
        facts["startedAt"] = incident.started_at.into();
        return resolve_incident_tx(
            tx,
            &incident,
            None,
            "LLM service failure rate recovered",
            facts,
            now,
            policy,
        );
    }
    let evaluation = match (sample.snapshot.is_some(), rate, recovery) {
        (false, _, _) => "sampling_unavailable",
        (_, None, _) => "awaiting_traffic",
        (_, _, true) => "verifying_recovery",
        _ => "observing",
    };
    let mut details = incident.details;
    if details["evaluation"].as_str() != Some(evaluation)
        || details["lastFailureAt"].as_i64() != last_failure
    {
        details["evaluation"] = evaluation.into();
        details["lastFailureAt"] = last_failure.into();
        tx.execute(
            "UPDATE alert_incidents SET details_json=?2 WHERE id=?1",
            params![incident.id, details.to_string()],
        )
        .map_err(|e| AppError::Internal(format!("update LLM evidence state: {e}")))?;
    }
    Ok(None)
}
