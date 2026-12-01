//! Agent CLI detection for the unified API host
//! (docs/model-hub-agent-routing-plan.md §4).
//!
//! Detection is a pure function of the request line and headers. It never
//! reads the body and never writes state; the caller records counters and
//! decides, from the Owner mode in [`policy`], whether a fingerprint result
//! takes part in routing. An Agent is a routing preference, never an
//! authorization boundary: a forged Agent can only move a request to another
//! rule set of the same user, and every request is re-authorized as before.
pub mod policy;
mod rules;
#[cfg(test)]
mod tests;

use axum::http::HeaderMap;
use serde::{Deserialize, Serialize};

/// Bumped whenever a rule in `rules.rs` changes. Written to the traffic view
/// and to audit samples so results under different rule sets can be compared.
pub const AGENT_DETECT_RULESET: &str = "2026-11-30.1";

/// Explicit declaration header. Removed before forwarding to a Share.
pub const AGENT_HEADER: &str = "x-tokenswitch-agent";

/// Reserved unified-host path prefix: `/agent/<key>/...`.
pub const AGENT_PATH_PREFIX: &str = "/agent/";

/// Request headers whose raw value is kept by audit redaction (§10.4) and is
/// the only header *value* a rule may read. Every other header is visible to
/// rules by presence only, so redacted samples can be re-evaluated offline.
pub const VALUE_HEADERS: &[&str] = &[
    "user-agent",
    "x-app",
    "originator",
    "anthropic-version",
    "anthropic-beta",
    "openai-beta",
    "x-stainless-lang",
    "x-stainless-runtime",
    "x-stainless-runtime-version",
    "x-stainless-os",
    "x-stainless-arch",
    "x-stainless-package-version",
    "x-grok-client-identifier",
    "x-grok-client-version",
    "x-openai-subagent",
    "x-goog-api-client",
    AGENT_HEADER,
    "x-opencode-client",
    "accept",
    "content-type",
];

pub fn is_value_header(name: &str) -> bool {
    VALUE_HEADERS.contains(&name)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub enum AgentKey {
    #[serde(rename = "claude-code")]
    ClaudeCode,
    #[serde(rename = "codex")]
    Codex,
    #[serde(rename = "grok")]
    Grok,
    #[serde(rename = "agy")]
    Agy,
    #[serde(rename = "opencode")]
    OpenCode,
    #[serde(rename = "pi")]
    Pi,
}

impl AgentKey {
    pub const ALL: [AgentKey; 6] = [
        AgentKey::ClaudeCode,
        AgentKey::Codex,
        AgentKey::Grok,
        AgentKey::Agy,
        AgentKey::OpenCode,
        AgentKey::Pi,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            AgentKey::ClaudeCode => "claude-code",
            AgentKey::Codex => "codex",
            AgentKey::Grok => "grok",
            AgentKey::Agy => "agy",
            AgentKey::OpenCode => "opencode",
            AgentKey::Pi => "pi",
        }
    }

    /// Exact key, ASCII case-insensitive, surrounding whitespace ignored.
    pub fn parse(raw: &str) -> Option<Self> {
        let raw = raw.trim();
        Self::ALL
            .into_iter()
            .find(|key| key.as_str().eq_ignore_ascii_case(raw))
    }

    pub const fn index(self) -> usize {
        self as usize
    }
}

impl std::fmt::Display for AgentKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DetectionSource {
    Path,
    Header,
    Fingerprint,
    None,
}

impl DetectionSource {
    pub const fn as_str(self) -> &'static str {
        match self {
            DetectionSource::Path => "path",
            DetectionSource::Header => "header",
            DetectionSource::Fingerprint => "fingerprint",
            DetectionSource::None => "none",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        Some(match raw {
            "path" => DetectionSource::Path,
            "header" => DetectionSource::Header,
            "fingerprint" => DetectionSource::Fingerprint,
            "none" => DetectionSource::None,
            _ => return None,
        })
    }

    pub const fn is_explicit(self) -> bool {
        matches!(self, DetectionSource::Path | DetectionSource::Header)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDetection {
    pub agent: Option<AgentKey>,
    pub source: DetectionSource,
    /// Short descriptor such as the Claude entrypoint or Codex originator.
    pub variant: Option<String>,
    /// Two fingerprint rules matched, or the path prefix and the declaration
    /// header named different Agents (the prefix wins).
    pub conflict: bool,
    /// Names of the signals that matched, plus UA product names. Never values
    /// such as session IDs.
    pub signals: Vec<String>,
}

impl AgentDetection {
    pub fn none() -> Self {
        Self {
            agent: None,
            source: DetectionSource::None,
            variant: None,
            conflict: false,
            signals: Vec::new(),
        }
    }
}

/// An explicit declaration named an Agent this Router does not know. The
/// unified host answers 404 for a path prefix and 400 for the header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentDetectError {
    pub agent_key: String,
    pub source: DetectionSource,
}

/// The `/agent/<key>/` prefix removed from the request URI, stored as a request
/// extension before the body log context is attached (§4.5).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentPathPrefix(pub String);

/// The Agent the unified API host resolved for a request, carried as a request
/// extension into the selected Share's proxy path. Display only: it feeds the
/// live ticker and the request log, never routing or billing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DetectedAgent(pub Option<AgentKey>);

/// The Agent to show for a request: the one the unified host already resolved,
/// otherwise a best-effort detection on this request. Never fails; a malformed
/// declaration is simply not shown.
pub fn display_agent(
    extensions: &axum::http::Extensions,
    app_type: Option<&str>,
    path: &str,
    headers: &HeaderMap,
    run_fingerprint: bool,
) -> Option<AgentKey> {
    if let Some(DetectedAgent(agent)) = extensions.get::<DetectedAgent>() {
        return *agent;
    }
    detect_agent_with(
        None,
        app_type,
        &path_template(path),
        headers,
        run_fingerprint,
    )
    .ok()
    .and_then(|detection| detection.agent)
}

/// Read access to request headers. Implemented for live `HeaderMap`s and for
/// redacted audit samples, so the same rules run on both.
pub trait HeaderView {
    /// Value of a header named in [`VALUE_HEADERS`]; `name` is lowercase.
    fn header_value(&self, name: &str) -> Option<&str>;
    fn has_header(&self, name: &str) -> bool;
    fn has_header_prefix(&self, prefix: &str) -> bool;
}

impl HeaderView for HeaderMap {
    fn header_value(&self, name: &str) -> Option<&str> {
        self.get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::trim)
    }
    fn has_header(&self, name: &str) -> bool {
        self.contains_key(name)
    }
    fn has_header_prefix(&self, prefix: &str) -> bool {
        self.keys().any(|name| name.as_str().starts_with(prefix))
    }
}

/// Ordered `(lowercase name, value)` pairs, as stored in audit samples.
pub struct HeaderPairs<'a>(pub &'a [(String, String)]);

impl HeaderView for HeaderPairs<'_> {
    fn header_value(&self, name: &str) -> Option<&str> {
        self.0
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.trim())
    }
    fn has_header(&self, name: &str) -> bool {
        self.0.iter().any(|(key, _)| key == name)
    }
    fn has_header_prefix(&self, prefix: &str) -> bool {
        self.0.iter().any(|(key, _)| key.starts_with(prefix))
    }
}

/// Splits `/agent/<key>/<rest>` into the key and `/<rest>`. A prefix with no
/// path left (`/agent/codex`, `/agent/codex/`) yields `/`, which the unified
/// host then rejects as an unsupported path. A segment that is not a
/// well-formed key is not a prefix and is left for the path check to reject.
pub fn split_agent_prefix(path: &str) -> Option<(String, String)> {
    let rest = path.strip_prefix(AGENT_PATH_PREFIX)?;
    let (key, tail) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, ""),
    };
    let well_formed = !key.is_empty()
        && key.len() <= 64
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
    if !well_formed {
        return None;
    }
    let tail = if tail.is_empty() { "/" } else { tail };
    Some((key.to_string(), tail.to_string()))
}

/// The request path as rules and audit samples see it: no query string, a
/// trailing `/` removed, and the Gemini model segment replaced by `<model>`.
pub fn path_template(path: &str) -> String {
    let path = path.split('?').next().unwrap_or(path);
    let path = if path.len() > 1 {
        path.trim_end_matches('/')
    } else {
        path
    };
    if let Some(index) = path.find("/models/") {
        let start = index + "/models/".len();
        let tail = &path[start..];
        if let Some(colon) = tail.rfind(':') {
            if colon > 0 {
                return format!("{}<model>{}", &path[..start], &tail[colon..]);
            }
        }
    }
    path.to_string()
}

/// Detects the Agent of one request (§4.2): path prefix, then declaration
/// header, then fingerprint rules. `path_prefix` is the key removed from the
/// URI, `app_type` the protocol of the rewritten path (`None` when it is not a
/// unified-host path) and `path_template` comes from [`path_template`].
pub fn detect_agent(
    path_prefix: Option<&str>,
    app_type: Option<&str>,
    path_template: &str,
    headers: &impl HeaderView,
) -> Result<AgentDetection, AgentDetectError> {
    detect_agent_with(path_prefix, app_type, path_template, headers, true)
}

/// [`detect_agent`] with the fingerprint stage switched by the Owner mode
/// (`off` skips it). Explicit declarations are always honoured.
pub fn detect_agent_with(
    path_prefix: Option<&str>,
    app_type: Option<&str>,
    path_template: &str,
    headers: &impl HeaderView,
    run_fingerprint: bool,
) -> Result<AgentDetection, AgentDetectError> {
    let from_path = match path_prefix {
        Some(raw) => Some(AgentKey::parse(raw).ok_or_else(|| AgentDetectError {
            agent_key: truncate(raw, 64),
            source: DetectionSource::Path,
        })?),
        None => None,
    };
    let from_header = match headers.header_value(AGENT_HEADER) {
        Some(raw) => Some(AgentKey::parse(raw).ok_or_else(|| AgentDetectError {
            agent_key: truncate(raw, 64),
            source: DetectionSource::Header,
        })?),
        None => None,
    };
    if let Some(agent) = from_path {
        let mut signals = vec!["path-prefix".to_string()];
        let conflict = from_header.is_some_and(|declared| declared != agent);
        if from_header.is_some() {
            signals.push(AGENT_HEADER.to_string());
        }
        return Ok(AgentDetection {
            agent: Some(agent),
            source: DetectionSource::Path,
            variant: None,
            conflict,
            signals,
        });
    }
    if let Some(agent) = from_header {
        return Ok(AgentDetection {
            agent: Some(agent),
            source: DetectionSource::Header,
            variant: None,
            conflict: false,
            signals: vec![AGENT_HEADER.to_string()],
        });
    }
    if !run_fingerprint {
        return Ok(AgentDetection::none());
    }
    let matches = rules::fingerprint(app_type, path_template, headers);
    Ok(match matches.len() {
        0 => AgentDetection::none(),
        1 => {
            let found = matches.into_iter().next().expect("one match");
            AgentDetection {
                agent: Some(found.agent),
                source: DetectionSource::Fingerprint,
                variant: found.variant,
                conflict: false,
                signals: found.signals,
            }
        }
        _ => AgentDetection {
            agent: None,
            source: DetectionSource::None,
            variant: None,
            conflict: true,
            signals: matches
                .iter()
                .map(|found| format!("match:{}", found.agent))
                .collect(),
        },
    })
}

/// Bounded printable descriptor; anything else is dropped.
pub(crate) fn truncate(raw: &str, max_chars: usize) -> String {
    raw.trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(max_chars)
        .collect()
}
