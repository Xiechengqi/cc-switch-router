use super::redact::{self, HeaderClass};
use super::store::{self, LabelUpdate, NewCapture, VerdictFilter};
use super::*;
use crate::agent_detect::{AgentDetection, AgentKey, DetectionSource};
use crate::db::{Connection, params};
use axum::http::{HeaderName, HeaderValue};
use chrono::{Duration as ChronoDuration, TimeZone};

fn db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    crate::schema::apply(&conn).unwrap();
    for user in ["u1", "u2", "admin"] {
        conn.execute(
            "INSERT INTO users(id,email_normalized,status,created_at,last_login_at)
             VALUES(?1,?2,'active',?3,?3)",
            params![user, format!("{user}@example.test"), "2026-11-30T00:00:00Z"],
        )
        .unwrap();
    }
    conn
}

fn now() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 11, 30, 8, 0, 0).unwrap()
}

fn header_map(pairs: &[(&str, &str)]) -> HeaderMap {
    let mut map = HeaderMap::new();
    for (name, value) in pairs {
        map.append(
            HeaderName::from_bytes(name.as_bytes()).unwrap(),
            HeaderValue::from_str(value).unwrap(),
        );
    }
    map
}

fn new_capture(max_signatures: i64) -> NewCapture {
    NewCapture {
        scope_user_id: None,
        filter: CaptureFilter::All,
        duration_minutes: 60,
        sample_rate_percent: 100,
        max_signatures,
        reason: "tune agy rule".into(),
    }
}

fn detection(agent: Option<AgentKey>) -> AgentDetection {
    AgentDetection {
        agent,
        source: if agent.is_some() {
            DetectionSource::Fingerprint
        } else {
            DetectionSource::None
        },
        variant: None,
        conflict: false,
        signals: Vec::new(),
    }
}

fn sample(session: &str, signature: &str, user: &str, agent: Option<AgentKey>) -> CaptureSample {
    CaptureSample {
        session_id: session.into(),
        signature: signature.into(),
        user_id: user.into(),
        app_type: "codex".into(),
        method: "POST".into(),
        path_template: "/v1/responses".into(),
        path_agent_key: String::new(),
        query_names: Vec::new(),
        headers: vec![
            ("originator".into(), "codex_cli_rs".into()),
            (
                "user-agent".into(),
                "codex_cli_rs/0.172.0 (Linux; x86_64)".into(),
            ),
        ],
        truncated: false,
        detection: detection(agent),
        seen_at: now(),
    }
}

fn sig(n: u8) -> String {
    format!("{n:02x}").repeat(32)
}

#[test]
fn redaction_drops_credentials_and_network_and_shapes_unknown_values() {
    assert_eq!(redact::classify("authorization"), HeaderClass::Credential);
    assert_eq!(redact::classify("x-api-key"), HeaderClass::Credential);
    assert_eq!(
        redact::classify("x-my-session-token"),
        HeaderClass::Credential
    );
    assert_eq!(redact::classify("x-forwarded-for"), HeaderClass::Network);
    assert_eq!(redact::classify("cf-connecting-ip"), HeaderClass::Network);
    assert_eq!(redact::classify("user-agent"), HeaderClass::Value);
    assert_eq!(redact::classify("session-id"), HeaderClass::Shape);

    let redacted = redact::redact_headers(&header_map(&[
        ("authorization", "Bearer sk-secret"),
        ("cookie", "session=abc"),
        ("x-forwarded-for", "203.0.113.9"),
        ("x-real-ip", "203.0.113.9"),
        ("user-agent", "pi/1.7.0 (linux; node/v22.11.0; x64)"),
        ("session-id", "3f1c7b8e-2a64-4d0e-9a51-6c2f0d9e4b17"),
        ("x-request-count", "42"),
        ("x-trace", "deadbeefcafe"),
        ("x-meta", "{\"a\":1}"),
        ("x-other", "hello"),
    ]));
    assert!(!redacted.truncated);
    assert_eq!(
        redacted.headers,
        vec![
            ("authorization".to_string(), String::new()),
            ("cookie".to_string(), String::new()),
            ("session-id".to_string(), "<uuid>".to_string()),
            (
                "user-agent".to_string(),
                "pi/1.7.0 (linux; node/v22.11.0; x64)".to_string()
            ),
            ("x-meta".to_string(), "<json>".to_string()),
            ("x-other".to_string(), "<len:5>".to_string()),
            ("x-request-count".to_string(), "<int>".to_string()),
            ("x-trace".to_string(), "<hex:12>".to_string()),
        ]
    );
    let text = serde_json::to_string(&redacted.headers).unwrap();
    for secret in [
        "sk-secret",
        "session=abc",
        "203.0.113.9",
        "hello",
        "deadbeef",
    ] {
        assert!(!text.contains(secret), "{secret} leaked into {text}");
    }
}

#[test]
fn redaction_bounds_values_and_header_count() {
    let long = "a".repeat(redact::MAX_VALUE_BYTES + 100);
    let redacted = redact::redact_pairs([("User-Agent".to_string(), long)]);
    assert_eq!(redacted.headers[0].0, "user-agent");
    assert_eq!(redacted.headers[0].1.len(), redact::MAX_VALUE_BYTES);

    let many = (0..redact::MAX_HEADERS + 5).map(|i| (format!("x-h{i:03}"), "v".to_string()));
    let redacted = redact::redact_pairs(many);
    assert_eq!(redacted.headers.len(), redact::MAX_HEADERS);
    assert!(redacted.truncated);
}

#[test]
fn query_names_keep_only_sorted_unique_names() {
    assert_eq!(
        redact::query_names(Some("pageSize=1000&key=SECRET&alt=sse&alt=json&=x")),
        vec!["alt".to_string(), "key".to_string(), "pageSize".to_string()]
    );
    assert!(redact::query_names(None).is_empty());
}

#[test]
fn signature_is_stable_across_header_order_and_values_that_only_differ_in_shape() {
    let a = redact::redact_headers(&header_map(&[
        ("user-agent", "codex_cli_rs/0.172.0"),
        ("session-id", "3f1c7b8e-2a64-4d0e-9a51-6c2f0d9e4b17"),
        ("authorization", "Bearer one"),
    ]));
    let b = redact::redact_headers(&header_map(&[
        ("authorization", "Bearer two"),
        ("session-id", "7d2a9c41-0b3e-4f6a-8c15-2e9b7a3d5f60"),
        ("user-agent", "codex_cli_rs/0.172.0"),
    ]));
    assert_eq!(a, b);
    let sign = |headers: &[(String, String)], path: &str, key: &str| {
        redact::signature("codex", "POST", path, key, &[], headers)
    };
    let base = sign(&a.headers, "/v1/responses", "");
    assert_eq!(base, sign(&b.headers, "/v1/responses", ""));
    assert_eq!(base.len(), 64);
    assert!(
        base.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    );
    assert_ne!(base, sign(&a.headers, "/v1/chat/completions", ""));
    assert_ne!(base, sign(&a.headers, "/v1/responses", "codex"));
    // Length prefixes keep field boundaries apart.
    assert_ne!(
        redact::signature("ab", "c", "", "", &[], &[]),
        redact::signature("a", "bc", "", "", &[], &[])
    );
}

#[test]
fn verdict_follows_the_contract() {
    assert_eq!(store::verdict(None, Some("codex")), "pending");
    assert_eq!(store::verdict(Some("codex"), Some("codex")), "match");
    assert_eq!(store::verdict(Some("other"), None), "match");
    assert_eq!(store::verdict(Some("unknown"), None), "match");
    assert_eq!(store::verdict(Some("pi"), Some("codex")), "misdetected");
    assert_eq!(store::verdict(Some("other"), Some("codex")), "misdetected");
    assert_eq!(store::verdict(Some("pi"), None), "missed");
}

#[test]
fn capture_filter_accepts_by_detection() {
    let identified = detection(Some(AgentKey::Codex));
    let none = detection(None);
    let conflict = AgentDetection {
        conflict: true,
        ..identified.clone()
    };
    assert!(CaptureFilter::All.accepts(&identified));
    assert!(!CaptureFilter::Unidentified.accepts(&identified));
    assert!(CaptureFilter::Unidentified.accepts(&none));
    assert!(CaptureFilter::UnidentifiedOrConflict.accepts(&conflict));
    assert!(!CaptureFilter::UnidentifiedOrConflict.accepts(&identified));
    for filter in [
        CaptureFilter::All,
        CaptureFilter::Unidentified,
        CaptureFilter::UnidentifiedOrConflict,
    ] {
        assert_eq!(CaptureFilter::parse(filter.as_str()), Some(filter));
    }
}

#[test]
fn aggregate_merges_samples_by_session_and_signature_in_first_seen_order() {
    let mut later = sample("s", &sig(1), "u2", None);
    later.seen_at = now() + ChronoDuration::seconds(5);
    let pending = aggregate(vec![
        sample("s", &sig(1), "u1", None),
        sample("s", &sig(2), "u1", None),
        later,
        sample("s", &sig(1), "u1", None),
    ]);
    assert_eq!(pending.len(), 2);
    assert_eq!(pending[0].first.signature, sig(1));
    assert_eq!(pending[0].hits, 3);
    assert_eq!(pending[0].users.len(), 2);
    assert_eq!(pending[0].last_seen_at, now() + ChronoDuration::seconds(5));
    assert_eq!(pending[1].hits, 1);
}

fn observe(runtime: &AgentAuditRuntime, user: &str, agent: Option<AgentKey>, ua: &str) {
    let headers = header_map(&[("user-agent", ua), ("authorization", "Bearer secret")]);
    runtime.observe(ObservedRequest {
        user_id: user,
        app_type: Some("codex"),
        method: "POST",
        path_template: "/v1/responses",
        path_agent_key: None,
        query: Some("a=1"),
        headers: &headers,
        detection: &detection(agent),
    });
}

#[tokio::test]
async fn observe_respects_scope_filter_and_signature_limit() {
    let meta = CaptureMeta {
        id: "s".into(),
        scope_user_id: Some("u1".into()),
        filter: CaptureFilter::Unidentified,
        sample_rate_percent: 100,
        max_signatures: 2,
        expires_at: Utc::now() + ChronoDuration::hours(1),
    };
    let runtime = AgentAuditRuntime::new(Some((meta.clone(), vec![])));
    let mut receiver = runtime.take_receiver().unwrap();
    assert!(runtime.take_receiver().is_none());
    assert!(runtime.user_notice("u1").is_some());
    assert!(runtime.user_notice("u2").is_none());

    observe(&runtime, "u2", None, "a"); // other user
    observe(&runtime, "u1", Some(AgentKey::Codex), "a"); // filtered out
    observe(&runtime, "u1", None, "a");
    observe(&runtime, "u1", None, "a"); // known signature still counts a hit
    observe(&runtime, "u1", None, "b");
    observe(&runtime, "u1", None, "c"); // third signature is over the limit
    let mut received = Vec::new();
    while let Ok(sample) = receiver.try_recv() {
        received.push(sample);
    }
    assert_eq!(received.len(), 3);
    assert!(
        received
            .iter()
            .all(|s| s.user_id == "u1" && s.session_id == "s")
    );
    assert_eq!(received[0].signature, received[1].signature);
    assert_eq!(received[0].query_names, vec!["a".to_string()]);
    assert!(
        received[0]
            .headers
            .contains(&("authorization".to_string(), String::new()))
    );
    assert_eq!(runtime.take_dropped(), Some(("s".into(), 1)));
    assert_eq!(runtime.take_dropped(), None);

    // Re-installing the same session keeps its state; clearing ends it.
    runtime.install(Some((meta, vec![])));
    observe(&runtime, "u1", None, "c");
    assert_eq!(runtime.take_dropped(), Some(("s".into(), 1)));
    runtime.install(None);
    assert!(runtime.user_notice("u1").is_none());
    observe(&runtime, "u1", None, "a");
    assert!(receiver.try_recv().is_err());
}

#[test]
fn expired_snapshot_neither_samples_nor_notifies() {
    let meta = CaptureMeta {
        id: "s".into(),
        scope_user_id: None,
        filter: CaptureFilter::All,
        sample_rate_percent: 100,
        max_signatures: 100,
        expires_at: Utc::now() - ChronoDuration::seconds(1),
    };
    let runtime = AgentAuditRuntime::new(Some((meta, vec![])));
    let mut receiver = runtime.take_receiver().unwrap();
    assert!(runtime.user_notice("u1").is_none());
    assert!(runtime.needs_expiry(Utc::now()));
    observe(&runtime, "u1", None, "a");
    assert!(receiver.try_recv().is_err());
}

#[test]
fn only_one_capture_session_runs_at_a_time() {
    let conn = db();
    let first = store::create_session(&conn, &new_capture(100), "admin", now()).unwrap();
    let error = store::create_session(&conn, &new_capture(100), "admin", now()).unwrap_err();
    match error {
        crate::error::AppError::Coded { code, details, .. } => {
            assert_eq!(code, "agent_capture_active");
            assert_eq!(details["captureId"], first.id.as_str());
        }
        other => panic!("unexpected {other:?}"),
    }
    // An expired session no longer blocks a new one.
    let later = now() + ChronoDuration::minutes(61);
    store::create_session(&conn, &new_capture(100), "admin", later).unwrap();
}

#[test]
fn flush_records_signatures_users_and_ends_the_session_at_the_limit() {
    let conn = db();
    let session = store::create_session(&conn, &new_capture(100), "admin", now()).unwrap();
    let id = session.id.as_str();
    let pending = aggregate(vec![
        sample(id, &sig(1), "u1", Some(AgentKey::Codex)),
        sample(id, &sig(1), "u2", Some(AgentKey::Codex)),
        sample(id, &sig(1), "deleted-user", Some(AgentKey::Codex)),
        sample(id, &sig(2), "u1", None),
    ]);
    let ended = store::flush(&conn, &pending, Some(&(id.to_string(), 4)), now()).unwrap();
    assert!(!ended);
    let view = store::signature_view(&conn, id, &sig(1)).unwrap().unwrap();
    assert_eq!(view.hit_count, 3);
    assert_eq!(view.user_count, 2, "a deleted user is skipped");
    assert_eq!(view.users, vec!["u1@example.test", "u2@example.test"]);
    assert_eq!(view.detected_agent.as_deref(), Some("codex"));
    assert_eq!(view.ruleset, crate::agent_detect::AGENT_DETECT_RULESET);
    assert_eq!(view.verdict, "pending");

    // A known signature only adds hits; it does not count against the limit.
    let again = aggregate(vec![sample(id, &sig(1), "u1", Some(AgentKey::Codex))]);
    store::flush(&conn, &again, None, now()).unwrap();
    let (signatures, hits, dropped): (i64, i64, i64) = conn
        .query_row(
            "SELECT signature_count, hit_count, dropped_count FROM agent_capture_sessions WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!((signatures, hits, dropped), (2, 5, 4));

    // Filling the session to max_signatures ends it with reason `limit`, and
    // new signatures past the limit are counted as dropped.
    let fill: Vec<_> = (10..=108)
        .map(|n| sample(id, &sig(n), "u1", None))
        .collect();
    let ended = store::flush(&conn, &aggregate(fill), None, now()).unwrap();
    assert!(ended);
    let (signatures, dropped, reason): (i64, i64, Option<String>) = conn
        .query_row(
            "SELECT signature_count, dropped_count, end_reason FROM agent_capture_sessions WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(signatures, 100);
    assert_eq!(dropped, 4 + 1);
    assert_eq!(reason.as_deref(), Some("limit"));

    // Samples arriving for an ended session are discarded.
    let late = aggregate(vec![sample(id, &sig(200), "u1", None)]);
    assert!(!store::flush(&conn, &late, None, now()).unwrap());
    assert!(
        store::signature_view(&conn, id, &sig(200))
            .unwrap()
            .is_none()
    );
    assert!(store::load_active(&conn).unwrap().is_none());
}

#[test]
fn labels_use_revisions_and_drive_verdict_filters_and_export() {
    let conn = db();
    let session = store::create_session(&conn, &new_capture(100), "admin", now()).unwrap();
    let id = session.id.as_str();
    let pending = aggregate(vec![
        sample(id, &sig(1), "u1", Some(AgentKey::Codex)),
        sample(id, &sig(2), "u1", None),
        sample(id, &sig(3), "u1", Some(AgentKey::Pi)),
    ]);
    store::flush(&conn, &pending, None, now()).unwrap();

    let one = sig(1);
    let two = sig(2);
    let three = sig(3);
    store::set_labels(
        &conn,
        id,
        &[LabelUpdate {
            signature: &one,
            expected_label_revision: 0,
        }],
        Some("codex"),
        Some("checked"),
        "admin",
        now(),
    )
    .unwrap();
    store::set_labels(
        &conn,
        id,
        &[
            LabelUpdate {
                signature: &two,
                expected_label_revision: 0,
            },
            LabelUpdate {
                signature: &three,
                expected_label_revision: 0,
            },
        ],
        Some("opencode"),
        None,
        "admin",
        now(),
    )
    .unwrap();

    // A stale revision is a conflict and reports the current one.
    let stale = store::set_labels(
        &conn,
        id,
        &[LabelUpdate {
            signature: &one,
            expected_label_revision: 0,
        }],
        Some("pi"),
        None,
        "admin",
        now(),
    )
    .unwrap_err();
    match stale {
        crate::error::AppError::Coded { code, details, .. } => {
            assert_eq!(code, "agent_capture_label_conflict");
            assert_eq!(details["labelRevision"], 1);
        }
        other => panic!("unexpected {other:?}"),
    }
    let missing = sig(99);
    let error = store::set_labels(
        &conn,
        id,
        &[LabelUpdate {
            signature: &missing,
            expected_label_revision: 0,
        }],
        Some("pi"),
        None,
        "admin",
        now(),
    )
    .unwrap_err();
    assert!(matches!(
        error,
        crate::error::AppError::Coded {
            code: "agent_capture_signature_not_found",
            ..
        }
    ));

    let page = store::list_signatures(&conn, id, VerdictFilter::All, None, 0, 50).unwrap();
    assert_eq!(page.counts.all, 3);
    assert_eq!(page.counts.matched, 1);
    assert_eq!(page.counts.mismatch, 2);
    assert_eq!(page.counts.unidentified, 1);
    assert_eq!(page.counts.pending, 0);
    let verdicts: std::collections::BTreeMap<_, _> = page
        .signatures
        .iter()
        .map(|view| (view.signature.clone(), view.verdict))
        .collect();
    assert_eq!(verdicts[&one], "match");
    assert_eq!(verdicts[&two], "missed");
    assert_eq!(verdicts[&three], "misdetected");
    let mismatched =
        store::list_signatures(&conn, id, VerdictFilter::Mismatch, None, 0, 1).unwrap();
    assert_eq!(mismatched.total, 2);
    assert_eq!(mismatched.signatures.len(), 1);
    assert_eq!(mismatched.next_offset, Some(1));
    let by_agent =
        store::list_signatures(&conn, id, VerdictFilter::All, Some(AgentKey::Pi), 0, 50).unwrap();
    assert_eq!(by_agent.total, 1);

    // Clearing a label clears its note and author.
    store::set_labels(
        &conn,
        id,
        &[LabelUpdate {
            signature: &one,
            expected_label_revision: 1,
        }],
        None,
        Some("ignored"),
        "admin",
        now(),
    )
    .unwrap();
    let cleared = store::signature_view(&conn, id, &one).unwrap().unwrap();
    assert_eq!(cleared.label, None);
    assert_eq!(cleared.label_note, None);
    assert_eq!(cleared.labeled_by, None);
    assert_eq!(cleared.label_revision, 2);

    // Export carries labelled rows only, in the fixture format.
    let fixtures = store::fixtures(&conn, id).unwrap();
    assert_eq!(fixtures.len(), 2);
    for case in &fixtures {
        assert!(
            case["source"]
                .as_str()
                .unwrap()
                .starts_with(&format!("capture:{id}/"))
        );
        assert_eq!(case["expected"]["agent"], "opencode");
        assert_eq!(case["appType"], "codex");
        assert_eq!(case["path"], "/v1/responses");
        assert!(case["pathAgentKey"].is_null());
        assert!(case["headers"].is_array());
    }
}

#[test]
fn reevaluate_rewrites_stale_detection_with_current_rules() {
    let conn = db();
    let session = store::create_session(&conn, &new_capture(100), "admin", now()).unwrap();
    let id = session.id.as_str();
    // Stored as unidentified, but the current Codex rule recognises it.
    let mut stale = sample(id, &sig(1), "u1", None);
    stale.headers = vec![
        ("originator".into(), "codex_cli_rs".into()),
        ("session-id".into(), "<uuid>".into()),
        ("thread-id".into(), "<uuid>".into()),
        (
            "user-agent".into(),
            "codex_cli_rs/0.172.0 (Ubuntu 24.4.0; x86_64)".into(),
        ),
    ];
    store::flush(&conn, &aggregate(vec![stale]), None, now()).unwrap();
    let (evaluated, changed) = store::reevaluate(&conn, id).unwrap();
    assert_eq!((evaluated, changed), (1, 1));
    let view = store::signature_view(&conn, id, &sig(1)).unwrap().unwrap();
    assert_eq!(view.detected_agent.as_deref(), Some("codex"));
    assert_eq!(view.detection_source, "fingerprint");
    assert_eq!(view.variant.as_deref(), Some("codex_cli_rs"));
    assert_eq!(store::reevaluate(&conn, id).unwrap(), (1, 0));

    // Re-evaluating a redacted sample gives the same answer as the live path.
    let evaluated = store::evaluate_sample("codex", "/v1/responses", "", &view.headers);
    assert_eq!(evaluated.agent, Some(AgentKey::Codex));
    // An unknown declared key in a sample counts as unidentified.
    let unknown = store::evaluate_sample("codex", "/v1/responses", "cursor", &[]);
    assert_eq!(unknown, AgentDetection::none());
}

#[test]
fn stop_delete_and_cleanup_follow_retention() {
    let conn = db();
    let session = store::create_session(&conn, &new_capture(100), "admin", now()).unwrap();
    let id = session.id.clone();
    store::flush(
        &conn,
        &aggregate(vec![sample(&id, &sig(1), "u1", None)]),
        None,
        now(),
    )
    .unwrap();
    let error = store::delete_session(&conn, &id, now()).unwrap_err();
    assert!(matches!(
        error,
        crate::error::AppError::Coded {
            code: "agent_capture_still_active",
            ..
        }
    ));
    let stopped = store::stop_session(&conn, &id, now()).unwrap();
    assert!(stopped.ended_at.is_some());
    // Stopping again is a no-op.
    assert_eq!(
        store::stop_session(&conn, &id, now() + ChronoDuration::minutes(5))
            .unwrap()
            .ended_at,
        stopped.ended_at
    );

    // Within retention nothing is removed.
    assert_eq!(
        store::cleanup(&conn, now() + ChronoDuration::days(29)).unwrap(),
        0
    );
    assert!(store::session_view(&conn, &id).unwrap().is_some());
    // After retention the session, its signatures and users are gone.
    assert_eq!(
        store::cleanup(&conn, now() + ChronoDuration::days(31)).unwrap(),
        1
    );
    assert!(store::session_view(&conn, &id).unwrap().is_none());
    let left: i64 = conn
        .query_row(
            "SELECT (SELECT COUNT(*) FROM agent_capture_signatures)
                  + (SELECT COUNT(*) FROM agent_capture_signature_users)",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(left, 0);

    // A second session can be deleted explicitly once stopped.
    let second = store::create_session(&conn, &new_capture(100), "admin", now()).unwrap();
    store::stop_session(&conn, &second.id, now()).unwrap();
    store::delete_session(&conn, &second.id, now()).unwrap();
    assert!(store::session_view(&conn, &second.id).unwrap().is_none());
}

#[test]
fn deleted_scope_user_captures_nobody() {
    let conn = db();
    let mut input = new_capture(100);
    input.scope_user_id = Some("u2".into());
    store::create_session(&conn, &input, "admin", Utc::now()).unwrap();
    conn.execute("PRAGMA foreign_keys = ON", []).unwrap();
    conn.execute("DELETE FROM users WHERE id = 'u2'", [])
        .unwrap();
    let (meta, known) = store::load_active(&conn).unwrap().unwrap();
    assert_eq!(meta.scope_user_id.as_deref(), Some(""));
    assert!(known.is_empty());
    let runtime = AgentAuditRuntime::new(Some((meta, known)));
    assert!(runtime.user_notice("u1").is_none());
    assert!(runtime.user_notice("u2").is_none());
}
