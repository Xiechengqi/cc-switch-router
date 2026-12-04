//! Evidence snippets: short windows of the normalized text around each hit,
//! with anything that looks like a credential or contact detail replaced,
//! capped at 4 KiB. Snippets are encrypted before they are stored.

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use super::rules::Span;

/// Characters kept on each side of a hit.
pub const CONTEXT_CHARS: usize = 100;
/// Total evidence budget, in bytes.
pub const MAX_EVIDENCE_BYTES: usize = 4096;

/// What is stored (encrypted) for an event.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub snippets: Vec<Snippet>,
    /// Some snippets were dropped or cut to fit the budget.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    /// Rule id that hit here; 0 for the guard model's submission.
    pub rule_id: i64,
    pub text: String,
}

static REDACTIONS: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
    [
        // Order matters: specific credential shapes before generic ones.
        (r"(?i)\b(?:https?|wss?|ftp)://\S+", "[url]"),
        (r"(?i)\bcookie\s*[:=]\s*[^\n]+", "cookie: [redacted]"),
        (r"(?i)\bset-cookie\s*[:=]\s*[^\n]+", "set-cookie: [redacted]"),
        (r"(?i)\bbearer\s+[a-z0-9._~+/=-]{8,}", "bearer [token]"),
        (r"\beyj[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{4,}", "[jwt]"),
        (r"(?i)\b(?:sk|pk|rk|ak)-[a-z0-9_-]{12,}", "[key]"),
        (r"(?i)\b(?:ghp|gho|ghu|ghs|github_pat|xox[abpr]|glpat)[_-][a-z0-9_-]{10,}", "[key]"),
        (r"(?i)\bakia[0-9a-z]{16}\b", "[key]"),
        (
            r#"(?i)\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd|pwd|token|auth|signature|sig)\s*[:=]\s*["']?[^\s"'&,;]+"#,
            "$1=[redacted]",
        ),
        (r"(?i)[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}", "[email]"),
        (r"\+?\d[\d -]{8,}\d", "[phone]"),
        (r"(?i)\b[0-9a-f]{32,}\b", "[hex]"),
        (r"[A-Za-z0-9+/_-]{40,}={0,2}", "[base64]"),
    ]
    .into_iter()
    .map(|(pattern, replacement)| {
        let regex = Regex::new(pattern).expect("redaction pattern compiles");
        (regex, replacement)
    })
    .collect()
});

/// Replaces credentials, URLs, emails, phone numbers and long encoded
/// strings in `text`.
pub fn redact(text: &str) -> String {
    let mut out = text.to_string();
    for (regex, replacement) in REDACTIONS.iter() {
        if regex.is_match(&out) {
            let replacement = if replacement.contains("$1") {
                // Keep the field name, drop the value.
                regex
                    .replace_all(&out, |caps: &regex::Captures<'_>| {
                        let whole = &caps[0];
                        let name_end = whole.find([':', '=']).unwrap_or(whole.len());
                        format!("{}=[redacted]", whole[..name_end].trim_end())
                    })
                    .into_owned()
            } else {
                regex.replace_all(&out, *replacement).into_owned()
            };
            out = replacement;
        }
    }
    out
}

/// Cuts `text` to at most `max` bytes on a character boundary.
fn cut(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// The window of `text` around `span`, [`CONTEXT_CHARS`] each side.
fn window(text: &str, span: Span) -> (usize, usize) {
    let start = text[..span.start.min(text.len())]
        .char_indices()
        .rev()
        .nth(CONTEXT_CHARS.saturating_sub(1))
        .map(|(i, _)| i)
        .unwrap_or(0);
    let end_from = span.end.min(text.len());
    let end = text[end_from..]
        .char_indices()
        .nth(CONTEXT_CHARS)
        .map(|(i, _)| end_from + i)
        .unwrap_or(text.len());
    // A window edge inside a long token (a key cut in half) leaves a piece
    // too short for the redaction patterns. Drop the partial token at each
    // edge instead, without eating into the hit itself.
    let token =
        |c: char| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '_' | '-' | '=' | '.');
    let hit_start = span.start.min(text.len()).max(start);
    let mut start = start;
    if text[..start].chars().next_back().is_some_and(token) {
        while start < hit_start && text[start..].chars().next().is_some_and(token) {
            start += 1;
        }
    }
    let hit_end = end_from.min(end);
    let mut end = end;
    if text[end..].chars().next().is_some_and(token) {
        while end > hit_end && text[..end].chars().next_back().is_some_and(token) {
            end -= 1;
        }
    }
    (start, end.max(start))
}

/// Builds evidence from hit spans in the normalized `text`. Overlapping
/// windows of the same rule are merged; each window is redacted.
pub fn build(text: &str, hits: &[(i64, Vec<Span>)]) -> Evidence {
    let mut evidence = Evidence::default();
    let mut used = 0usize;
    for (rule_id, spans) in hits {
        let mut windows: Vec<(usize, usize)> =
            spans.iter().map(|span| window(text, *span)).collect();
        windows.sort_unstable();
        let mut merged: Vec<(usize, usize)> = Vec::new();
        for (start, end) in windows {
            match merged.last_mut() {
                Some(last) if start <= last.1 => last.1 = last.1.max(end),
                _ => merged.push((start, end)),
            }
        }
        for (start, end) in merged {
            // The same window may already be stored for another rule.
            let snippet = redact(&text[start..end]);
            if evidence.snippets.iter().any(|s| s.text == snippet) {
                continue;
            }
            let room = MAX_EVIDENCE_BYTES.saturating_sub(used);
            if room < 16 {
                evidence.truncated = true;
                return evidence;
            }
            let kept = cut(&snippet, room);
            if kept.len() < snippet.len() {
                evidence.truncated = true;
            }
            used += kept.len();
            evidence.snippets.push(Snippet {
                rule_id: *rule_id,
                text: kept.to_string(),
            });
        }
    }
    evidence
}

/// Evidence for a guard-model event without rule hits: the start of the
/// submitted text.
pub fn build_from_submission(submitted: &str) -> Evidence {
    let redacted = redact(submitted);
    let kept = cut(&redacted, MAX_EVIDENCE_BYTES);
    Evidence {
        truncated: kept.len() < redacted.len(),
        snippets: vec![Snippet {
            rule_id: 0,
            text: kept.to_string(),
        }],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_credentials_and_contacts() {
        let text = "call +86 138 0013 8000 or mail a.b@example.com, key sk-abcdefghijklmnop1234 \
                    see https://x.test/a?b=c token=abc123 cookie: sid=1; x=2";
        let out = redact(text);
        for leaked in ["138", "example.com", "sk-abc", "x.test", "abc123", "sid=1"] {
            assert!(!out.contains(leaked), "{leaked} leaked in {out}");
        }
        assert!(out.contains("[email]") && out.contains("[key]") && out.contains("[url]"));
        let hex = "deadbeef".repeat(5);
        assert_eq!(redact(&hex), "[hex]");
        assert_eq!(redact("写一个注册机"), "写一个注册机");
    }

    #[test]
    fn snippets_stay_within_budget() {
        let text = format!("{}注册机{}", "前".repeat(300), "后".repeat(300));
        let start = "前".len() * 300;
        let evidence = build(
            &text,
            &[(
                7,
                vec![Span {
                    start,
                    end: start + "注册机".len(),
                }],
            )],
        );
        assert_eq!(evidence.snippets.len(), 1);
        let snippet = &evidence.snippets[0].text;
        assert!(snippet.contains("注册机"));
        assert_eq!(snippet.chars().count(), CONTEXT_CHARS * 2 + 3);

        // A key cut by the window edge is dropped, not left half visible.
        let key = "Q".repeat(30);
        let text = format!("{key}{} 注册机", "中".repeat(CONTEXT_CHARS - 10));
        let start = text.find("注册机").unwrap();
        let evidence = build(
            &text,
            &[(
                7,
                vec![Span {
                    start,
                    end: start + "注册机".len(),
                }],
            )],
        );
        assert!(!evidence.snippets[0].text.contains('Q'));

        let many: Vec<Span> = (0..100)
            .map(|i| Span {
                start: i * 600,
                end: i * 600 + 3,
            })
            .collect();
        // Distinct CJK text, so windows neither repeat (and get deduplicated)
        // nor collapse to an ASCII token edge.
        let long: String = (0..60_000 / 3)
            .map(|i| char::from_u32(0x4E00 + i as u32).unwrap())
            .collect();
        let evidence = build(&long, &[(1, many)]);
        let total: usize = evidence.snippets.iter().map(|s| s.text.len()).sum();
        assert!(total <= MAX_EVIDENCE_BYTES);
        assert!(evidence.truncated);
    }
}
