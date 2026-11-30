//! Fingerprint rules, first set (plan §4.3). Ruleset [`super::AGENT_DETECT_RULESET`].
//!
//! Every rule needs at least two Agent-specific signals, or one specific signal
//! plus a structural one. SDK-only signals (`x-stainless-*`, `x-goog-api-client`,
//! `OpenAI/`, `Anthropic/`, `google-genai-sdk/`) never identify an Agent alone.
//! A rule reads only the values of [`super::VALUE_HEADERS`], the presence of
//! any other header, the protocol and the path template; `value()` asserts it.
//!
//! Sources were checked at the commits in `clients/SOURCES.tsv` as of
//! 2026-11-30 (plan §3.1). Bump the ruleset when anything here changes.
use super::{AgentKey, HeaderView, is_value_header, truncate};

pub(super) struct RuleMatch {
    pub agent: AgentKey,
    pub variant: Option<String>,
    pub signals: Vec<String>,
}

fn value<'a>(headers: &'a impl HeaderView, name: &str) -> Option<&'a str> {
    debug_assert!(
        is_value_header(name),
        "detection rule read the value of non-whitelisted header {name}"
    );
    headers.header_value(name).filter(|value| !value.is_empty())
}

pub(super) fn fingerprint(
    app_type: Option<&str>,
    path_template: &str,
    headers: &impl HeaderView,
) -> Vec<RuleMatch> {
    let user_agent = value(headers, "user-agent").unwrap_or("");
    [
        claude_code(user_agent, headers),
        codex(user_agent, headers),
        grok(user_agent, headers),
        agy(user_agent, app_type, path_template, headers),
        opencode(user_agent, headers),
        pi(user_agent, headers),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// Claude Code. Closed bundle: installed 2.1.329 binary strings (UA builder,
/// `{"x-app":…?"cli-bg":"cli",…,"X-Claude-Code-Session-Id":…}`) and
/// `clients/claude-code@800e2c899002:CHANGELOG.md` (session header for proxies).
/// UA `claude-cli/<ver> (external, <entrypoint>[, agent-sdk/<v>]…)`.
fn claude_code(user_agent: &str, headers: &impl HeaderView) -> Option<RuleMatch> {
    let rest = user_agent.strip_prefix("claude-cli/")?;
    if !rest.starts_with(|ch: char| ch.is_ascii_digit()) {
        return None;
    }
    let x_app = value(headers, "x-app").filter(|app| matches!(*app, "cli" | "cli-bg"));
    let session = headers.has_header("x-claude-code-session-id");
    if x_app.is_none() && !session {
        return None;
    }
    let mut signals = vec!["user-agent:claude-cli".to_string()];
    if x_app.is_some() {
        signals.push("x-app".into());
    }
    if session {
        signals.push("x-claude-code-session-id".into());
    }
    let details = parenthesized(rest);
    let variant = details.and_then(|details| {
        let items: Vec<&str> = details.split(',').map(str::trim).collect();
        if items.iter().any(|item| item.starts_with("agent-sdk/")) {
            Some("agent-sdk".to_string())
        } else if items.first() == Some(&"external") {
            items
                .get(1)
                .filter(|entry| !entry.is_empty())
                .map(|entry| truncate(entry, 48))
        } else {
            None
        }
    });
    Some(RuleMatch {
        agent: AgentKey::ClaudeCode,
        variant,
        signals,
    })
}

/// Codex CLI. `clients/codex@f0f10409318a:codex-rs/login/src/auth/default_client.rs:42-43,65,107,141-166,493-495`
/// (originator and `<originator>/<ver> (…)` UA), `codex-rs/codex-api/src/requests/headers.rs:27`
/// (`session-id`, `thread-id`). `codex_atlas` and `codex_chatgpt_desktop` are the
/// ChatGPT desktop originators (`is_first_party_chat_originator`), not Codex CLI.
fn codex(user_agent: &str, headers: &impl HeaderView) -> Option<RuleMatch> {
    let originator = value(headers, "originator")?;
    if matches!(originator, "codex_atlas" | "codex_chatgpt_desktop") {
        return None;
    }
    let ua_tail = user_agent.strip_prefix(originator)?;
    if !ua_tail.starts_with('/') {
        return None;
    }
    let official = matches!(originator, "codex_cli_rs" | "codex-tui" | "codex_vscode")
        || originator.starts_with("Codex ");
    let session = headers.has_header("session-id") && headers.has_header("thread-id");
    if !official && !session {
        return None;
    }
    let mut signals = vec![
        "originator".to_string(),
        "user-agent:originator".to_string(),
    ];
    if session {
        signals.push("session-id+thread-id".into());
    }
    Some(RuleMatch {
        agent: AgentKey::Codex,
        variant: Some(truncate(originator, 48)),
        signals,
    })
}

/// Grok Build. `clients/grok@2bdd1d6a6369:crates/codegen/xai-grok-sampler/src/client.rs:48,51,71-75,595-605`
/// (`x-grok-client-identifier`, `grok-shell/<ver>` UA, per-request IDs).
fn grok(user_agent: &str, headers: &impl HeaderView) -> Option<RuleMatch> {
    let identifier = value(headers, "x-grok-client-identifier")?;
    let shell = user_agent.contains("grok-shell/");
    let ids = headers.has_header("x-grok-conv-id") || headers.has_header("x-grok-req-id");
    if !shell && !ids {
        return None;
    }
    let mut signals = vec!["x-grok-client-identifier".to_string()];
    if shell {
        signals.push("user-agent:grok-shell".into());
    }
    if ids {
        signals.push("x-grok-conv-id|x-grok-req-id".into());
    }
    Some(RuleMatch {
        agent: AgentKey::Grok,
        variant: Some(truncate(identifier, 48)),
        signals,
    })
}

/// Antigravity CLI. Closed: static analysis of the 1.5.20 binary
/// (`codeassistclient.userAgent` `%s/%s/%s (%s)`, `gateway.(*AuthProvider).SetHTTPHeaders`,
/// `GeminiAPIKeyAuthProvider`, `CodeAssistClient.buildGatewayHTTPRequest`) and
/// `clients/agy@461050d89884:CHANGELOG.md:298,1097,1108`. The surface must be
/// `cli`: `antigravity/ide/`, `antigravity/hub/` and the old Node IDE UA share
/// the builder. agy builds its own requests, so any `x-stainless-*` rules it out.
fn agy(
    user_agent: &str,
    app_type: Option<&str>,
    path_template: &str,
    headers: &impl HeaderView,
) -> Option<RuleMatch> {
    let fields = agy_user_agent_fields(user_agent)?;
    let auth_method = fields
        .iter()
        .find(|(key, _)| *key == "auth_method")
        .map(|(_, value)| *value)?;
    let gemini_path = app_type == Some("gemini")
        && (path_template == "/v1beta/models" || path_template.starts_with("/v1beta/models/"));
    let openai_path =
        app_type == Some("codex") && matches!(path_template, "/v1/chat/completions" | "/v1/models");
    let consistent = match auth_method {
        "gateway" => gemini_path || openai_path,
        "gemini_api_key" => gemini_path,
        _ => false,
    };
    if !consistent || headers.has_header_prefix("x-stainless-") {
        return None;
    }
    Some(RuleMatch {
        agent: AgentKey::Agy,
        variant: Some(auth_method.to_string()),
        signals: vec![
            "user-agent:antigravity/cli".into(),
            "auth_method".into(),
            "protocol-path".into(),
        ],
    })
}

/// Parses `antigravity/cli/<d>.<d>.<d>\S* (aidev_client; os_type=…; arch=…[; k=v]…)`
/// exactly, returning the optional `k=v` items.
fn agy_user_agent_fields(user_agent: &str) -> Option<Vec<(&str, &str)>> {
    let rest = user_agent.strip_prefix("antigravity/cli/")?;
    let (version, tail) = rest.split_once(' ')?;
    if !semver_prefix(version) {
        return None;
    }
    let inner = tail.strip_prefix('(')?.strip_suffix(')')?;
    if inner.contains(['(', ')']) {
        return None;
    }
    let mut items = inner.split(';');
    if items.next()? != "aidev_client" {
        return None;
    }
    let os_type = next_item_or_end(&mut items)??.strip_prefix("os_type=")?;
    let arch = next_item_or_end(&mut items)??.strip_prefix("arch=")?;
    if os_type.is_empty() || arch.is_empty() {
        return None;
    }
    let mut fields = Vec::new();
    while let Some(item) = next_item_or_end(&mut items)? {
        let (key, value) = item.split_once('=')?;
        if key.is_empty() || !key.bytes().all(|b| b.is_ascii_lowercase() || b == b'_') {
            return None;
        }
        fields.push((key, value));
    }
    Some(fields)
}

/// `Some(None)` at the end, `Some(Some(item))` for a well-formed `; item`,
/// `None` for a malformed separator.
fn next_item_or_end<'a>(items: &mut std::str::Split<'a, char>) -> Option<Option<&'a str>> {
    match items.next() {
        None => Some(None),
        Some(item) => item.strip_prefix(' ').map(Some),
    }
}

/// OpenCode. `clients/opencode@7badd5f1ff81:packages/core/src/app.ts:22`,
/// `packages/cli/src/version.ts:8-10` (`opencode/<channel>/<version>/<client>`),
/// `packages/core/src/session/model-request.ts:323-327` (session headers). The
/// installed 1.19.6 binary sends the same UA and session headers to custom
/// providers, so the rule uses only those.
fn opencode(user_agent: &str, headers: &impl HeaderView) -> Option<RuleMatch> {
    let rest = user_agent.strip_prefix("opencode/")?;
    let mut segments = rest.splitn(3, '/');
    let channel = segments.next()?;
    let version = segments.next()?;
    let tail = segments.next()?;
    let client: &str = tail
        .split(|ch: char| ch == '/' || ch.is_whitespace())
        .next()
        .unwrap_or("");
    if [channel, version, client]
        .iter()
        .any(|part| part.is_empty() || part.contains(char::is_whitespace))
    {
        return None;
    }
    let session = headers.has_header("x-opencode-session-id");
    let affinity = headers.has_header("x-session-affinity");
    if !session && !affinity {
        return None;
    }
    let mut signals = vec!["user-agent:opencode".to_string()];
    if session {
        signals.push("x-opencode-session-id".into());
    }
    if affinity {
        signals.push("x-session-affinity".into());
    }
    let mut variant = truncate(client, 40);
    if headers.has_header("x-opencode-parent-session-id") {
        variant.push_str("+subagent");
        signals.push("x-opencode-parent-session-id".into());
    }
    Some(RuleMatch {
        agent: AgentKey::OpenCode,
        variant: Some(variant),
        signals,
    })
}

/// pi. `clients/pi@31f506b8b574:packages/ai/src/utils/identity.ts:75-83,141-143`
/// (detailed UA `pi/<ver> (<platform>; node/v<x>|bun/<x>; <arch>)`) and
/// `packages/ai/package.json` (official Anthropic/OpenAI JS SDKs keep
/// `x-stainless-lang: js` and the runtime header). The SDK headers only
/// corroborate the UA; short and custom identities are not recognised.
/// Stainless `internal/detect-platform` has no Bun branch: under Bun it reports
/// `node` (Bun's `process` passes the Node check) or `unknown`, never `bun`.
fn pi(user_agent: &str, headers: &impl HeaderView) -> Option<RuleMatch> {
    let runtime = pi_user_agent_runtime(user_agent)?;
    let sdk_runtime = value(headers, "x-stainless-runtime");
    let runtime_consistent = match runtime {
        "bun" => matches!(sdk_runtime, Some("node" | "unknown")),
        _ => sdk_runtime == Some("node"),
    };
    if value(headers, "x-stainless-lang") != Some("js") || !runtime_consistent {
        return None;
    }
    Some(RuleMatch {
        agent: AgentKey::Pi,
        variant: Some(runtime.to_string()),
        signals: vec![
            "user-agent:pi".into(),
            "x-stainless-lang".into(),
            "x-stainless-runtime".into(),
        ],
    })
}

/// Matches `^pi/\d+\.\d+\.\d+\S* \([^;]+; (node|bun)/[^;]+; [^)]+\)$`.
fn pi_user_agent_runtime(user_agent: &str) -> Option<&'static str> {
    let rest = user_agent.strip_prefix("pi/")?;
    let (version, tail) = rest.split_once(' ')?;
    if !semver_prefix(version) {
        return None;
    }
    let inner = tail.strip_prefix('(')?.strip_suffix(')')?;
    if inner.contains(')') {
        return None;
    }
    let (platform, rest) = inner.split_once(';')?;
    let rest = rest.strip_prefix(' ')?;
    let (runtime_part, arch) = rest.split_once(';')?;
    let arch = arch.strip_prefix(' ')?;
    if platform.is_empty() || arch.is_empty() {
        return None;
    }
    let (runtime, runtime_version) = runtime_part.split_once('/')?;
    if runtime_version.is_empty() {
        return None;
    }
    match runtime {
        "node" => Some("node"),
        "bun" => Some("bun"),
        _ => None,
    }
}

/// `\d+\.\d+\.\d+\S*` over a token that already has no whitespace.
fn semver_prefix(token: &str) -> bool {
    let mut parts = token.splitn(3, '.');
    let digits = |part: Option<&str>| {
        part.is_some_and(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
    };
    if !digits(parts.next()) || !digits(parts.next()) {
        return false;
    }
    let patch = parts.next().unwrap_or("");
    patch.starts_with(|ch: char| ch.is_ascii_digit()) && !token.contains(char::is_whitespace)
}

/// Content of the first `( … )` group after the version token.
fn parenthesized(rest: &str) -> Option<&str> {
    let start = rest.find('(')?;
    let end = rest[start..].find(')')? + start;
    Some(&rest[start + 1..end])
}
