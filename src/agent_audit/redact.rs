//! Redaction and signatures of captured request heads (plan §10.4, §10.5).
//!
//! A header is classified in this order: credential (name only, value
//! dropped), network (dropped entirely), whitelist (raw value, at most 512
//! bytes), everything else (value replaced by its shape). Credentials are
//! checked first, so a future whitelist entry whose name contains a credential
//! keyword still loses its value.
use crate::agent_detect::is_value_header;
use axum::http::HeaderMap;
use sha2::{Digest, Sha256};

pub const MAX_HEADERS: usize = 64;
pub const MAX_SAMPLE_BYTES: usize = 8 * 1024;
pub const MAX_VALUE_BYTES: usize = 512;

const CREDENTIAL_HEADERS: &[&str] = &[
    "authorization",
    "proxy-authorization",
    "x-api-key",
    "x-goog-api-key",
    "cookie",
];
const CREDENTIAL_KEYWORDS: &[&str] = &["token", "secret", "auth", "key", "signature", "password"];
const NETWORK_HEADERS: &[&str] = &[
    "forwarded",
    "x-real-ip",
    "cf-connecting-ip",
    "true-client-ip",
    "via",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeaderClass {
    Credential,
    Network,
    Value,
    Shape,
}

/// `name` must be lowercase, as `HeaderMap` stores it.
pub fn classify(name: &str) -> HeaderClass {
    if CREDENTIAL_HEADERS.contains(&name)
        || CREDENTIAL_KEYWORDS
            .iter()
            .any(|keyword| name.contains(keyword))
    {
        return HeaderClass::Credential;
    }
    if name.starts_with("x-forwarded-") || NETWORK_HEADERS.contains(&name) {
        return HeaderClass::Network;
    }
    if is_value_header(name) {
        return HeaderClass::Value;
    }
    HeaderClass::Shape
}

/// The shape of a value whose content must not be stored.
pub fn shape(value: &str) -> String {
    let value = value.trim();
    if value.is_empty() {
        return "<empty>".into();
    }
    if is_uuid(value) {
        return "<uuid>".into();
    }
    if value.bytes().all(|b| b.is_ascii_digit()) {
        return "<int>".into();
    }
    if value.len() >= 8 && value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return format!("<hex:{}>", value.len());
    }
    if (value.starts_with('{') && value.ends_with('}'))
        || (value.starts_with('[') && value.ends_with(']'))
    {
        return "<json>".into();
    }
    format!("<len:{}>", value.len())
}

fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

fn truncate_bytes(value: &str, max: usize) -> &str {
    if value.len() <= max {
        return value;
    }
    let mut end = max;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    &value[..end]
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RedactedHeaders {
    /// Sorted by name, then by redacted value, so equal requests produce equal
    /// lists whatever order the client sent them in.
    pub headers: Vec<(String, String)>,
    pub truncated: bool,
}

pub fn redact_headers(headers: &HeaderMap) -> RedactedHeaders {
    redact_pairs(headers.iter().map(|(name, value)| {
        (
            name.as_str().to_string(),
            String::from_utf8_lossy(value.as_bytes()).into_owned(),
        )
    }))
}

/// Same as [`redact_headers`] for `(name, value)` pairs; names are lowercased.
pub fn redact_pairs(pairs: impl IntoIterator<Item = (String, String)>) -> RedactedHeaders {
    let mut kept = Vec::new();
    for (name, value) in pairs {
        let name = name.to_ascii_lowercase();
        let value = match classify(&name) {
            HeaderClass::Credential => String::new(),
            HeaderClass::Network => continue,
            HeaderClass::Value => truncate_bytes(value.trim(), MAX_VALUE_BYTES).to_string(),
            HeaderClass::Shape => shape(&value),
        };
        kept.push((name, value));
    }
    kept.sort();
    let mut truncated = false;
    let mut bytes = 0usize;
    let mut out = Vec::with_capacity(kept.len().min(MAX_HEADERS));
    for (name, value) in kept {
        let size = name.len() + value.len();
        if out.len() >= MAX_HEADERS || bytes + size > MAX_SAMPLE_BYTES {
            truncated = true;
            continue;
        }
        bytes += size;
        out.push((name, value));
    }
    RedactedHeaders {
        headers: out,
        truncated,
    }
}

/// Query parameter names only, sorted and de-duplicated. Values never leave
/// the request.
pub fn query_names(query: Option<&str>) -> Vec<String> {
    let mut names = query
        .unwrap_or("")
        .split('&')
        .filter_map(|pair| {
            let name = pair.split('=').next().unwrap_or("").trim();
            (!name.is_empty()).then(|| crate::agent_detect::truncate(name, 64))
        })
        .collect::<Vec<_>>();
    names.sort();
    names.dedup();
    names.truncate(32);
    names
}

/// SHA-256 (hex) over the protocol, method, path template, path-prefix key,
/// query parameter names and the sorted redacted header list. Fields are
/// length-prefixed so no two different inputs share an encoding.
pub fn signature(
    app_type: &str,
    method: &str,
    path_template: &str,
    path_agent_key: &str,
    query_names: &[String],
    headers: &[(String, String)],
) -> String {
    let mut hasher = Sha256::new();
    let mut field = |value: &str| {
        hasher.update((value.len() as u64).to_be_bytes());
        hasher.update(value.as_bytes());
    };
    field("agent-capture-v1");
    field(app_type);
    field(method);
    field(path_template);
    field(path_agent_key);
    field(&query_names.join("&"));
    for (name, value) in headers {
        field(name);
        field(value);
    }
    hex::encode(hasher.finalize())
}
