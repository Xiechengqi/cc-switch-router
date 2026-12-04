//! Regression samples shipped with the Router, one JSON object per line in
//! `samples/<category>.jsonl`: `{"text", "expect", "lang", "source", "note"}`.
//! Owner samples (encrypted, in the database) are checked the same way.

use std::sync::LazyLock;

use serde::Deserialize;

use super::manage::Expect;
use super::normalize::{normalize, truncate_head_tail};
use super::rules::{RuleSet, RuleStatus, Tier};

const FILES: &[(&str, &str)] = &[
    ("terror", include_str!("samples/terror.jsonl")),
    ("sexual", include_str!("samples/sexual.jsonl")),
    ("political", include_str!("samples/political.jsonl")),
    ("violence", include_str!("samples/violence.jsonl")),
    ("cracking", include_str!("samples/cracking.jsonl")),
];

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Line {
    text: String,
    expect: Expect,
    #[serde(default)]
    lang: String,
    #[serde(default)]
    note: String,
    #[serde(default)]
    #[allow(dead_code)]
    source: String,
}

#[derive(Debug, Clone)]
pub struct BuiltinSample {
    /// `builtin:<category>:<line>`.
    pub id: String,
    pub category: &'static str,
    pub expect: Expect,
    pub text: String,
    pub lang: String,
    pub note: String,
}

/// Parses every sample file. A malformed line panics: the files ship with
/// the binary and the sample test parses them.
pub static BUILTIN_SAMPLES: LazyLock<Vec<BuiltinSample>> = LazyLock::new(|| {
    let mut out = Vec::new();
    for (category, file) in FILES {
        for (index, raw) in file.lines().enumerate() {
            let raw = raw.trim();
            if raw.is_empty() || raw.starts_with("//") {
                continue;
            }
            let line: Line = serde_json::from_str(raw).unwrap_or_else(|error| {
                panic!("samples/{category}.jsonl line {}: {error}", index + 1)
            });
            out.push(BuiltinSample {
                id: format!("builtin:{category}:{}", index + 1),
                category,
                expect: line.expect,
                text: line.text,
                lang: line.lang,
                note: line.note,
            });
        }
    }
    out
});

/// What the local rules alone decide for `text` when every rule in the set
/// is treated as `status` would be (trial rules count only when
/// `include_trial`). Returns the outcome and the matched rule indexes.
pub fn local_outcome(set: &RuleSet, text: &str, include_trial: bool) -> (Expect, Vec<usize>) {
    let (cut, _) = truncate_head_tail(text);
    let norm = normalize(&cut);
    let mut outcome = Expect::Allow;
    let mut matched = Vec::new();
    for hit in set.evaluate(&norm) {
        if !hit.matched() {
            continue;
        }
        let def = &set.rules[hit.rule].def;
        let live = match def.status {
            RuleStatus::Active => true,
            RuleStatus::Trial => include_trial,
            RuleStatus::Disabled => false,
        };
        if !live {
            continue;
        }
        matched.push(hit.rule);
        match def.tier {
            Tier::Strict => outcome = Expect::Block,
            Tier::Signal if outcome == Expect::Allow => outcome = Expect::Signal,
            Tier::Signal => {}
        }
    }
    (outcome, matched)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::request_moderation::builtin::BUILTIN_RULES;

    /// Every shipped sample against the shipped rules, all active. Reports
    /// every mismatch at once so a rule change shows its whole effect.
    #[test]
    fn builtin_rules_match_builtin_samples() {
        let defs = BUILTIN_RULES
            .iter()
            .enumerate()
            .map(|(i, rule)| {
                let mut def = rule.def(i as i64 + 1);
                def.status = RuleStatus::Active;
                def
            })
            .collect();
        let (set, errors) = RuleSet::compile(1, defs);
        assert!(
            errors.is_empty(),
            "built-in rules failed to compile: {errors:?}"
        );
        let mut mismatches = Vec::new();
        for sample in BUILTIN_SAMPLES.iter() {
            let (got, matched) = local_outcome(&set, &sample.text, false);
            // A signal sample may also pass untouched only if no rule should
            // flag it; block and allow must be exact.
            if got != sample.expect {
                let rules: Vec<&str> = matched
                    .iter()
                    .map(|&i| set.rules[i].def.key.as_str())
                    .collect();
                mismatches.push(format!(
                    "{} expect {:?} got {:?} via {:?}: {}",
                    sample.id, sample.expect, got, rules, sample.text
                ));
            }
        }
        assert!(
            mismatches.is_empty(),
            "{} sample mismatches:\n{}",
            mismatches.len(),
            mismatches.join("\n")
        );
    }
}
