use super::policy::{DetectionMode, routing_agent};
use super::*;
use axum::http::{HeaderMap, HeaderName, HeaderValue};
use serde::Deserialize;
use std::path::{Path, PathBuf};

fn headers(pairs: &[(&str, &str)]) -> HeaderMap {
    let mut map = HeaderMap::new();
    for (name, value) in pairs {
        map.append(
            HeaderName::from_bytes(name.as_bytes()).unwrap(),
            HeaderValue::from_str(value).unwrap(),
        );
    }
    map
}

fn detect(
    prefix: Option<&str>,
    app: &str,
    path: &str,
    pairs: &[(&str, &str)],
) -> Result<AgentDetection, AgentDetectError> {
    detect_agent(prefix, Some(app), &path_template(path), &headers(pairs))
}

#[test]
fn agent_key_parses_exact_keys_case_insensitively() {
    for key in AgentKey::ALL {
        assert_eq!(AgentKey::parse(key.as_str()), Some(key));
        assert_eq!(
            AgentKey::parse(&format!("  {}  ", key.as_str().to_uppercase())),
            Some(key)
        );
        assert_eq!(AgentKey::ALL[key.index()], key);
        let json = serde_json::to_string(&key).unwrap();
        assert_eq!(json, format!("\"{}\"", key.as_str()));
        assert_eq!(serde_json::from_str::<AgentKey>(&json).unwrap(), key);
    }
    for raw in ["", "claude", "claude_code", "gemini", "open-code", "*"] {
        assert_eq!(AgentKey::parse(raw), None, "{raw:?}");
    }
}

#[test]
fn split_agent_prefix_keeps_the_rest_of_the_path() {
    assert_eq!(
        split_agent_prefix("/agent/codex/v1/responses"),
        Some(("codex".into(), "/v1/responses".into()))
    );
    assert_eq!(
        split_agent_prefix("/agent/claude-code/v1/messages"),
        Some(("claude-code".into(), "/v1/messages".into()))
    );
    // Unknown but well-formed keys are still split so the caller can 404.
    assert_eq!(
        split_agent_prefix("/agent/unknown_cli/v1/models"),
        Some(("unknown_cli".into(), "/v1/models".into()))
    );
    assert_eq!(
        split_agent_prefix("/agent/codex"),
        Some(("codex".into(), "/".into()))
    );
    assert_eq!(
        split_agent_prefix("/agent/codex/"),
        Some(("codex".into(), "/".into()))
    );
    for path in [
        "/v1/responses",
        "/agent/",
        "/agent//v1/responses",
        "/agent/co.dex/v1/responses",
        "/agent/co%20dex/v1/responses",
        "/agents/codex/v1/responses",
    ] {
        assert_eq!(split_agent_prefix(path), None, "{path}");
    }
    let long = format!("/agent/{}/v1/models", "a".repeat(65));
    assert_eq!(split_agent_prefix(&long), None);
    let max = format!("/agent/{}/v1/models", "a".repeat(64));
    assert!(split_agent_prefix(&max).is_some());
}

#[test]
fn path_template_drops_query_trailing_slash_and_gemini_model() {
    assert_eq!(path_template("/v1/messages?beta=true"), "/v1/messages");
    assert_eq!(path_template("/v1/models/"), "/v1/models");
    assert_eq!(path_template("/"), "/");
    assert_eq!(
        path_template("/v1beta/models/gemini-3-pro:streamGenerateContent?alt=sse"),
        "/v1beta/models/<model>:streamGenerateContent"
    );
    assert_eq!(
        path_template("/gemini/v1beta/models/tuned/a:b:generateContent"),
        "/gemini/v1beta/models/<model>:generateContent"
    );
    // A model list or a model without a method keeps its segment.
    assert_eq!(path_template("/v1beta/models"), "/v1beta/models");
    assert_eq!(
        path_template("/v1beta/models/gemini-3-pro"),
        "/v1beta/models/gemini-3-pro"
    );
}

#[test]
fn path_prefix_wins_over_header_and_marks_conflict() {
    let detection = detect(
        Some("codex"),
        "codex",
        "/v1/responses",
        &[(AGENT_HEADER, "pi")],
    )
    .unwrap();
    assert_eq!(detection.agent, Some(AgentKey::Codex));
    assert_eq!(detection.source, DetectionSource::Path);
    assert!(detection.conflict);

    let same = detect(
        Some("codex"),
        "codex",
        "/v1/responses",
        &[(AGENT_HEADER, "CODEX")],
    )
    .unwrap();
    assert!(!same.conflict);
}

#[test]
fn declaration_header_beats_fingerprint() {
    let detection = detect(
        None,
        "claude",
        "/v1/messages",
        &[
            ("user-agent", "claude-cli/2.1.329 (external, cli)"),
            ("x-app", "cli"),
            (AGENT_HEADER, "opencode"),
        ],
    )
    .unwrap();
    assert_eq!(detection.agent, Some(AgentKey::OpenCode));
    assert_eq!(detection.source, DetectionSource::Header);
    assert!(!detection.conflict);
}

#[test]
fn unknown_declarations_are_errors_with_their_source() {
    let error = detect(Some("cursor"), "codex", "/v1/responses", &[]).unwrap_err();
    assert_eq!(error.agent_key, "cursor");
    assert_eq!(error.source, DetectionSource::Path);

    let error = detect(None, "codex", "/v1/responses", &[(AGENT_HEADER, "cursor")]).unwrap_err();
    assert_eq!(error.agent_key, "cursor");
    assert_eq!(error.source, DetectionSource::Header);

    // An unknown path key is reported even when the header is valid.
    let error = detect(
        Some("cursor"),
        "codex",
        "/v1/responses",
        &[(AGENT_HEADER, "codex")],
    )
    .unwrap_err();
    assert_eq!(error.source, DetectionSource::Path);

    // The echoed key is bounded.
    let long = "x".repeat(200);
    let error = detect(None, "codex", "/v1/responses", &[(AGENT_HEADER, &long)]).unwrap_err();
    assert_eq!(error.agent_key.chars().count(), 64);
}

#[test]
fn fingerprint_stage_is_skipped_when_mode_is_off() {
    let claude = [
        ("user-agent", "claude-cli/2.1.329 (external, cli)"),
        ("x-app", "cli"),
    ];
    let map = headers(&claude);
    let off = detect_agent_with(None, Some("claude"), "/v1/messages", &map, false).unwrap();
    assert_eq!(off, AgentDetection::none());
    let on = detect_agent_with(None, Some("claude"), "/v1/messages", &map, true).unwrap();
    assert_eq!(on.agent, Some(AgentKey::ClaudeCode));

    // Explicit declarations still apply with fingerprints off.
    let declared = headers(&[(AGENT_HEADER, "grok")]);
    let explicit =
        detect_agent_with(None, Some("claude"), "/v1/messages", &declared, false).unwrap();
    assert_eq!(explicit.agent, Some(AgentKey::Grok));
    assert_eq!(explicit.source, DetectionSource::Header);
}

#[test]
fn routing_agent_follows_the_owner_mode() {
    let fingerprint = AgentDetection {
        agent: Some(AgentKey::Codex),
        source: DetectionSource::Fingerprint,
        variant: None,
        conflict: false,
        signals: Vec::new(),
    };
    let header = AgentDetection {
        source: DetectionSource::Header,
        ..fingerprint.clone()
    };
    let path = AgentDetection {
        source: DetectionSource::Path,
        ..fingerprint.clone()
    };
    for mode in [
        DetectionMode::Off,
        DetectionMode::Observe,
        DetectionMode::Route,
    ] {
        assert_eq!(routing_agent(mode, &header), Some(AgentKey::Codex));
        assert_eq!(routing_agent(mode, &path), Some(AgentKey::Codex));
        assert_eq!(routing_agent(mode, &AgentDetection::none()), None);
    }
    assert_eq!(routing_agent(DetectionMode::Off, &fingerprint), None);
    assert_eq!(routing_agent(DetectionMode::Observe, &fingerprint), None);
    assert_eq!(
        routing_agent(DetectionMode::Route, &fingerprint),
        Some(AgentKey::Codex)
    );
}

#[test]
fn detection_runtime_counts_by_agent_and_source() {
    let runtime = policy::AgentDetectRuntime::new(policy::PolicySnapshot {
        mode: DetectionMode::Observe,
        version: 1,
        updated_by: None,
        updated_at: "2026-11-30T00:00:00Z".into(),
    });
    let mut detection = AgentDetection {
        agent: Some(AgentKey::Pi),
        source: DetectionSource::Fingerprint,
        variant: None,
        conflict: false,
        signals: Vec::new(),
    };
    runtime.record(&detection);
    detection.source = DetectionSource::Header;
    runtime.record(&detection);
    runtime.record(&AgentDetection {
        conflict: true,
        ..AgentDetection::none()
    });
    let view = runtime.counters();
    assert_eq!(view.total, 3);
    assert_eq!(view.unidentified, 1);
    assert_eq!(view.conflicts, 1);
    let pi = view
        .by_agent
        .iter()
        .find(|count| count.agent_key == AgentKey::Pi)
        .unwrap();
    assert_eq!((pi.path, pi.header, pi.fingerprint), (0, 1, 1));
    assert_eq!(view.by_agent.len(), AgentKey::ALL.len());

    // Only a newer policy version replaces the snapshot.
    let mut older = runtime.policy();
    older.mode = DetectionMode::Route;
    runtime.install(older.clone());
    assert_eq!(runtime.mode(), DetectionMode::Observe);
    older.version = 2;
    runtime.install(older);
    assert_eq!(runtime.mode(), DetectionMode::Route);
}

#[test]
fn header_pairs_and_header_map_agree() {
    let pairs = vec![
        (
            "user-agent".to_string(),
            "pi/1.7.0 (linux; node/v22.11.0; x64)".to_string(),
        ),
        ("x-stainless-lang".to_string(), "js".to_string()),
        ("x-stainless-runtime".to_string(), "node".to_string()),
    ];
    let map = headers(
        &pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect::<Vec<_>>(),
    );
    let from_pairs = detect_agent(None, Some("claude"), "/v1/messages", &HeaderPairs(&pairs));
    let from_map = detect_agent(None, Some("claude"), "/v1/messages", &map);
    assert_eq!(from_pairs, from_map);
    assert_eq!(from_map.unwrap().agent, Some(AgentKey::Pi));
}

#[test]
fn rules_never_read_values_outside_the_whitelist() {
    // Non-whitelisted headers are checked by presence only; a debug assertion
    // in `rules::value` fires on any other read. Run every rule against a
    // request carrying all known presence-only headers.
    let map = headers(&[
        ("user-agent", "claude-cli/2.1.329 (external, cli)"),
        ("x-app", "cli"),
        ("x-claude-code-session-id", "s"),
        ("originator", "codex_cli_rs"),
        ("session-id", "s"),
        ("thread-id", "t"),
        ("x-grok-client-identifier", "grok-shell"),
        ("x-grok-conv-id", "c"),
        ("x-opencode-session-id", "o"),
        ("x-session-affinity", "a"),
        ("x-opencode-parent-session-id", "p"),
        ("x-stainless-lang", "js"),
        ("x-stainless-runtime", "node"),
    ]);
    for app in ["claude", "codex", "gemini"] {
        for path in ["/v1/messages", "/v1/responses", "/v1beta/models"] {
            let _ = detect_agent(None, Some(app), path, &map);
        }
    }
    let _ = detect_agent(None, None, "/", &map);
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureCase {
    source: String,
    app_type: Option<String>,
    path: String,
    path_agent_key: Option<String>,
    headers: Vec<(String, String)>,
    expected: FixtureExpected,
    #[serde(default)]
    note: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureExpected {
    agent: Option<AgentKey>,
    #[serde(default)]
    source: Option<DetectionSource>,
    #[serde(default)]
    variant: Option<String>,
    #[serde(default)]
    conflict: Option<bool>,
}

fn fixture_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            fixture_files(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "json") {
            out.push(path);
        }
    }
}

/// Every case under `tests/fixtures/agent_detect` (plan §9 item 5), including
/// cases exported from capture sessions. Paths go through the same template
/// step as live requests and audit samples, and header names are lowercased
/// as the redactor stores them.
#[test]
fn fixtures_detect_the_expected_agent() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agent_detect");
    let mut files = Vec::new();
    fixture_files(&root, &mut files);
    files.sort();
    assert!(
        !files.is_empty(),
        "no fixtures found under {}",
        root.display()
    );
    let mut covered = std::collections::BTreeSet::new();
    let mut failures = Vec::new();
    let mut total = 0;
    for file in &files {
        let raw = std::fs::read_to_string(file).unwrap();
        let cases: Vec<FixtureCase> = serde_json::from_str(&raw)
            .unwrap_or_else(|error| panic!("{}: {error}", file.display()));
        for (index, case) in cases.iter().enumerate() {
            total += 1;
            assert!(
                !case.source.trim().is_empty(),
                "{}#{index}: source",
                file.display()
            );
            let pairs: Vec<(String, String)> = case
                .headers
                .iter()
                .map(|(name, value)| (name.to_ascii_lowercase(), value.clone()))
                .collect();
            let result = detect_agent(
                case.path_agent_key.as_deref(),
                case.app_type.as_deref(),
                &path_template(&case.path),
                &HeaderPairs(&pairs),
            );
            let label = format!(
                "{}#{index} ({})",
                file.strip_prefix(&root).unwrap_or(file).display(),
                case.note.as_deref().unwrap_or(&case.source)
            );
            let detection = match result {
                Ok(detection) => detection,
                Err(error) => {
                    failures.push(format!("{label}: error {error:?}"));
                    continue;
                }
            };
            if detection.agent != case.expected.agent {
                failures.push(format!(
                    "{label}: agent {:?}, expected {:?} (signals {:?})",
                    detection.agent, case.expected.agent, detection.signals
                ));
                continue;
            }
            if let Some(agent) = detection.agent {
                covered.insert(agent);
            }
            if let Some(source) = case.expected.source {
                if detection.source != source {
                    failures.push(format!(
                        "{label}: source {:?}, expected {source:?}",
                        detection.source
                    ));
                }
            }
            if let Some(variant) = &case.expected.variant {
                if detection.variant.as_ref() != Some(variant) {
                    failures.push(format!(
                        "{label}: variant {:?}, expected {variant:?}",
                        detection.variant
                    ));
                }
            }
            if let Some(conflict) = case.expected.conflict {
                if detection.conflict != conflict {
                    failures.push(format!(
                        "{label}: conflict {}, expected {conflict}",
                        detection.conflict
                    ));
                }
            }
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {total} fixture cases failed:\n{}",
        failures.len(),
        failures.join("\n")
    );
    // Every Agent has at least one positive fingerprint or declaration case.
    for agent in AgentKey::ALL {
        assert!(covered.contains(&agent), "no fixture detects {agent}");
    }
}

#[test]
fn display_agent_prefers_the_unified_host_detection() {
    let mut extensions = axum::http::Extensions::new();
    extensions.insert(DetectedAgent(Some(AgentKey::OpenCode)));
    // The resolved Agent wins even though this request now declares another.
    let declared = headers(&[(AGENT_HEADER, "codex")]);
    assert_eq!(
        display_agent(&extensions, Some("codex"), "/v1/responses", &declared, true),
        Some(AgentKey::OpenCode)
    );

    // A resolved "unknown" stays unknown rather than being re-detected.
    let mut unknown = axum::http::Extensions::new();
    unknown.insert(DetectedAgent(None));
    assert_eq!(
        display_agent(&unknown, Some("codex"), "/v1/responses", &declared, true),
        None
    );
}

#[test]
fn display_agent_detects_direct_requests_and_ignores_bad_declarations() {
    let empty = axum::http::Extensions::new();
    let declared = headers(&[(AGENT_HEADER, "codex")]);
    assert_eq!(
        display_agent(&empty, Some("codex"), "/v1/responses", &declared, false),
        Some(AgentKey::Codex)
    );
    let malformed = headers(&[(AGENT_HEADER, "not-an-agent")]);
    assert_eq!(
        display_agent(&empty, Some("codex"), "/v1/responses", &malformed, true),
        None
    );
}
