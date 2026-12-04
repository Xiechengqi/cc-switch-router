//! Rule definitions and the compiled rule set.
//!
//! A rule matches in one of three ways:
//! - **combo**: an action word and an object word in the same sentence,
//!   at most `window` characters apart, in either order;
//! - **terms**: any one word (signal rules only: a lone word never proves
//!   intent);
//! - **regex**: a Rust `regex` over the normalized text.
//!
//! Exclusions (words or patterns) apply only to the sentence a hit is in.
//! Words are normalized like request text (see [`super::normalize`]). An
//! ASCII word only matches whole words; end it with `*` to allow suffixes
//! (`crack*` matches `cracking`).
//!
//! All word lists across the rule set compile into one Aho-Corasick
//! automaton, so one pass over the text finds every word of every rule;
//! regex rules are prefiltered with one `RegexSet`. Rust `regex` runs in
//! linear time, so no rule can stall a request.

use std::collections::{BTreeMap, HashMap};

use aho_corasick::{AhoCorasick, MatchKind};
use regex::{Regex, RegexBuilder, RegexSet, RegexSetBuilder};
use serde::{Deserialize, Serialize};

use super::normalize::{is_sentence_break, normalize};

pub const MAX_RULES: usize = 1000;
pub const MAX_WORDS_PER_LIST: usize = 500;
pub const MAX_WORD_CHARS: usize = 64;
pub const MAX_PATTERN_BYTES: usize = 4096;
pub const MAX_WINDOW: u32 = 200;
pub const DEFAULT_WINDOW: u32 = 40;
/// Compiled size limit of one rule's regex.
const RULE_REGEX_SIZE: usize = 1 << 20;
/// Compiled size limit of the regex prefilter over the whole set.
const SET_REGEX_SIZE: usize = 16 << 20;
/// Hits kept per rule (term and regex spans, combo pairs).
const MAX_OCCURRENCES: usize = 256;
/// Action and object occurrences kept per rule. Much higher than
/// [`MAX_OCCURRENCES`]: with a low cap, 256 harmless uses of a common action
/// word early in the text would push the real pair out of the list. Pairing
/// stays cheap because [`combo_spans`] only looks at nearby objects.
const MAX_COMBO_OCCURRENCES: usize = 16_384;
/// Spans kept per hit, for evidence and explanations.
const MAX_SPANS: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tier {
    Strict,
    Signal,
}

impl Tier {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Strict => "strict",
            Self::Signal => "signal",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "strict" => Some(Self::Strict),
            "signal" => Some(Self::Signal),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuleStatus {
    Disabled,
    Trial,
    Active,
}

impl RuleStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Disabled => "disabled",
            Self::Trial => "trial",
            Self::Active => "active",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "disabled" => Some(Self::Disabled),
            "trial" => Some(Self::Trial),
            "active" => Some(Self::Active),
            _ => None,
        }
    }
}

/// How a rule matches. Stored as JSON in `match_json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MatchSpec {
    Combo {
        actions: Vec<String>,
        objects: Vec<String>,
        #[serde(default = "default_window")]
        window: u32,
    },
    Terms {
        terms: Vec<String>,
    },
    Regex {
        pattern: String,
    },
}

fn default_window() -> u32 {
    DEFAULT_WINDOW
}

impl MatchSpec {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Combo { .. } => "combo",
            Self::Terms { .. } => "terms",
            Self::Regex { .. } => "regex",
        }
    }
}

/// Context that clears a hit in its own sentence. Stored as JSON.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Exclusions {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub terms: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub patterns: Vec<String>,
}

/// One rule as stored (or drafted).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuleDef {
    /// Database id; 0 for an unsaved draft.
    pub id: i64,
    pub key: String,
    pub name: String,
    pub category: String,
    pub tier: Tier,
    pub status: RuleStatus,
    pub revision: i64,
    pub spec: MatchSpec,
    pub exclusions: Exclusions,
}

/// A rule definition problem, tied to the field to fix.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RuleError {
    pub field: &'static str,
    pub message: String,
}

impl RuleError {
    fn new(field: &'static str, message: impl Into<String>) -> Self {
        Self {
            field,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for RuleError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.field, self.message)
    }
}

/// A word as written in a rule, compiled for matching.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Word {
    text: String,
    /// The word starts with an ASCII letter or digit: the character before
    /// it must not be one.
    check_start: bool,
    /// Same for the end, unless the word was written with a trailing `*`.
    check_end: bool,
}

fn compile_word(raw: &str, field: &'static str) -> Result<Word, RuleError> {
    let raw = raw.trim();
    let (body, prefix) = match raw.strip_suffix('*') {
        Some(body) => (body, true),
        None => (raw, false),
    };
    let text = normalize(body);
    if text.is_empty() {
        return Err(RuleError::new(field, format!("empty word {raw:?}")));
    }
    if text.chars().count() > MAX_WORD_CHARS {
        return Err(RuleError::new(
            field,
            format!("word {raw:?} is longer than {MAX_WORD_CHARS} characters"),
        ));
    }
    if text.chars().any(is_sentence_break) {
        return Err(RuleError::new(
            field,
            format!("word {raw:?} contains a sentence break"),
        ));
    }
    let first = text.chars().next().unwrap();
    let last = text.chars().next_back().unwrap();
    Ok(Word {
        check_start: first.is_ascii_alphanumeric(),
        check_end: !prefix && last.is_ascii_alphanumeric(),
        text,
    })
}

fn compile_words(list: &[String], field: &'static str) -> Result<Vec<Word>, RuleError> {
    if list.len() > MAX_WORDS_PER_LIST {
        return Err(RuleError::new(
            field,
            format!("at most {MAX_WORDS_PER_LIST} words"),
        ));
    }
    let mut words = Vec::with_capacity(list.len());
    for raw in list {
        let word = compile_word(raw, field)?;
        if !words.contains(&word) {
            words.push(word);
        }
    }
    Ok(words)
}

fn compile_regex(pattern: &str, field: &'static str) -> Result<Regex, RuleError> {
    if pattern.trim().is_empty() {
        return Err(RuleError::new(field, "pattern is empty"));
    }
    if pattern.len() > MAX_PATTERN_BYTES {
        return Err(RuleError::new(
            field,
            format!("pattern is longer than {MAX_PATTERN_BYTES} bytes"),
        ));
    }
    let regex = RegexBuilder::new(pattern)
        .size_limit(RULE_REGEX_SIZE)
        .build()
        .map_err(|error| RuleError::new(field, error.to_string()))?;
    if regex.is_match("") {
        return Err(RuleError::new(field, "pattern matches empty text"));
    }
    Ok(regex)
}

/// A rule ready to match.
#[derive(Debug)]
struct Compiled {
    words: CompiledWords,
    regex: Option<Regex>,
    exclude_words: Vec<Word>,
    exclude_regex: Option<Regex>,
    window: usize,
}

#[derive(Debug)]
enum CompiledWords {
    Combo {
        actions: Vec<Word>,
        objects: Vec<Word>,
    },
    Terms(Vec<Word>),
    None,
}

/// Checks and compiles one rule definition.
fn compile_rule(def: &RuleDef) -> Result<Compiled, RuleError> {
    if def.name.trim().is_empty() {
        return Err(RuleError::new("name", "name is empty"));
    }
    if def.category.trim().is_empty() {
        return Err(RuleError::new("category", "category is empty"));
    }
    let (words, regex, window) = match &def.spec {
        MatchSpec::Combo {
            actions,
            objects,
            window,
        } => {
            if actions.is_empty() {
                return Err(RuleError::new("actions", "add at least one action word"));
            }
            if objects.is_empty() {
                return Err(RuleError::new("objects", "add at least one object word"));
            }
            if *window == 0 || *window > MAX_WINDOW {
                return Err(RuleError::new(
                    "window",
                    format!("window must be 1–{MAX_WINDOW} characters"),
                ));
            }
            (
                CompiledWords::Combo {
                    actions: compile_words(actions, "actions")?,
                    objects: compile_words(objects, "objects")?,
                },
                None,
                *window as usize,
            )
        }
        MatchSpec::Terms { terms } => {
            if def.tier != Tier::Signal {
                return Err(RuleError::new(
                    "tier",
                    "a word list can only be a signal rule",
                ));
            }
            if terms.is_empty() {
                return Err(RuleError::new("terms", "add at least one word"));
            }
            (
                CompiledWords::Terms(compile_words(terms, "terms")?),
                None,
                0,
            )
        }
        MatchSpec::Regex { pattern } => (
            CompiledWords::None,
            Some(compile_regex(pattern, "pattern")?),
            0,
        ),
    };
    let exclude_words = compile_words(&def.exclusions.terms, "exclusions")?;
    if def.exclusions.patterns.len() > 32 {
        return Err(RuleError::new("exclusionPatterns", "at most 32 patterns"));
    }
    let exclude_regex = if def.exclusions.patterns.is_empty() {
        None
    } else {
        for pattern in &def.exclusions.patterns {
            compile_regex(pattern, "exclusionPatterns")?;
        }
        let joined = def
            .exclusions
            .patterns
            .iter()
            .map(|pattern| format!("(?:{pattern})"))
            .collect::<Vec<_>>()
            .join("|");
        Some(compile_regex(&joined, "exclusionPatterns")?)
    };
    Ok(Compiled {
        words,
        regex,
        exclude_words,
        exclude_regex,
        window,
    })
}

/// Checks a definition without building a set.
pub fn validate(def: &RuleDef) -> Result<(), RuleError> {
    compile_rule(def).map(|_| ())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Role {
    Action,
    Object,
    Term,
    Exclude,
}

/// One rule's place in the set.
#[derive(Debug)]
pub struct SetRule {
    pub def: RuleDef,
    compiled: Compiled,
}

/// The compiled rules the proxy matches against. Immutable; a new set is
/// built and swapped in on every change.
#[derive(Debug, Default)]
pub struct RuleSet {
    pub version: i64,
    pub rules: Vec<SetRule>,
    automaton: Option<AhoCorasick>,
    /// Per automaton pattern: its word and the rules using it.
    patterns: Vec<(Word, Vec<(usize, Role)>)>,
    regex_set: Option<RegexSet>,
    /// Rule index for each `regex_set` pattern.
    regex_rules: Vec<usize>,
}

/// A byte range in the normalized text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

/// What one rule found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuleHit {
    /// Index into [`RuleSet::rules`].
    pub rule: usize,
    /// Matches that count (not excluded).
    pub spans: Vec<Span>,
    /// Matches an exclusion cleared, with the exclusion text that did it.
    pub excluded: Vec<(Span, String)>,
}

impl RuleHit {
    pub fn matched(&self) -> bool {
        !self.spans.is_empty()
    }
}

impl RuleSet {
    /// Compiles `defs` (disabled ones are left out). A rule that fails to
    /// compile is skipped and reported; the rest still work.
    pub fn compile(version: i64, defs: Vec<RuleDef>) -> (Self, Vec<(RuleDef, RuleError)>) {
        let mut errors = Vec::new();
        let mut rules = Vec::new();
        for def in defs {
            if def.status == RuleStatus::Disabled {
                continue;
            }
            if rules.len() >= MAX_RULES {
                errors.push((
                    def,
                    RuleError::new("rules", format!("over {MAX_RULES} rules")),
                ));
                continue;
            }
            match compile_rule(&def) {
                Ok(compiled) => rules.push(SetRule { def, compiled }),
                Err(error) => errors.push((def, error)),
            }
        }

        let mut pattern_index: HashMap<Word, usize> = HashMap::new();
        let mut patterns: Vec<(Word, Vec<(usize, Role)>)> = Vec::new();
        let mut add = |word: &Word, rule: usize, role: Role| {
            let index = *pattern_index.entry(word.clone()).or_insert_with(|| {
                patterns.push((word.clone(), Vec::new()));
                patterns.len() - 1
            });
            let uses = &mut patterns[index].1;
            if !uses.contains(&(rule, role)) {
                uses.push((rule, role));
            }
        };
        for (index, rule) in rules.iter().enumerate() {
            match &rule.compiled.words {
                CompiledWords::Combo { actions, objects } => {
                    actions.iter().for_each(|w| add(w, index, Role::Action));
                    objects.iter().for_each(|w| add(w, index, Role::Object));
                }
                CompiledWords::Terms(terms) => {
                    terms.iter().for_each(|w| add(w, index, Role::Term));
                }
                CompiledWords::None => {}
            }
            rule.compiled
                .exclude_words
                .iter()
                .for_each(|w| add(w, index, Role::Exclude));
        }
        let automaton = if patterns.is_empty() {
            None
        } else {
            AhoCorasick::builder()
                .match_kind(MatchKind::Standard)
                .build(patterns.iter().map(|(word, _)| word.text.as_str()))
                .map_err(
                    |error| tracing::error!(%error, "request moderation word automaton failed"),
                )
                .ok()
        };

        let regex_rules: Vec<usize> = rules
            .iter()
            .enumerate()
            .filter(|(_, rule)| rule.compiled.regex.is_some())
            .map(|(index, _)| index)
            .collect();
        let regex_set = if regex_rules.is_empty() {
            None
        } else {
            RegexSetBuilder::new(regex_rules.iter().map(|index| {
                rules[*index].compiled.regex.as_ref().unwrap().as_str()
            }))
            .size_limit(SET_REGEX_SIZE)
            .build()
            .map_err(|error| tracing::warn!(%error, "request moderation regex prefilter too large; matching rules one by one"))
            .ok()
        };

        (
            Self {
                version,
                rules,
                automaton,
                patterns,
                regex_set,
                regex_rules,
            },
            errors,
        )
    }

    pub fn is_empty(&self) -> bool {
        self.rules.is_empty()
    }

    /// Matches `text` (already normalized). Returns every rule that matched
    /// or was cleared by an exclusion.
    pub fn evaluate(&self, text: &str) -> Vec<RuleHit> {
        if self.rules.is_empty() || text.is_empty() {
            return Vec::new();
        }
        let sentences = Sentences::new(text);
        #[derive(Default)]
        struct Found {
            actions: Vec<Span>,
            objects: Vec<Span>,
            terms: Vec<Span>,
            /// Sentence index → the exclusion word found there.
            excluded: BTreeMap<usize, String>,
        }
        let mut found: BTreeMap<usize, Found> = BTreeMap::new();
        if let Some(automaton) = &self.automaton {
            let bytes = text.as_bytes();
            for m in automaton.find_overlapping_iter(text) {
                let (word, uses) = &self.patterns[m.pattern().as_usize()];
                if word.check_start && m.start() > 0 && bytes[m.start() - 1].is_ascii_alphanumeric()
                {
                    continue;
                }
                if word.check_end && m.end() < bytes.len() && bytes[m.end()].is_ascii_alphanumeric()
                {
                    continue;
                }
                let span = Span {
                    start: m.start(),
                    end: m.end(),
                };
                for (rule, role) in uses {
                    let entry = found.entry(*rule).or_default();
                    let list = match role {
                        Role::Action => &mut entry.actions,
                        Role::Object => &mut entry.objects,
                        Role::Term => &mut entry.terms,
                        Role::Exclude => {
                            entry
                                .excluded
                                .entry(sentences.index_of(span.start))
                                .or_insert_with(|| word.text.clone());
                            continue;
                        }
                    };
                    let cap = match role {
                        Role::Term => MAX_OCCURRENCES,
                        _ => MAX_COMBO_OCCURRENCES,
                    };
                    if list.len() < cap {
                        list.push(span);
                    }
                }
            }
        }

        let mut regex_spans: BTreeMap<usize, Vec<Span>> = BTreeMap::new();
        let candidates: Vec<usize> = match &self.regex_set {
            Some(set) => set
                .matches(text)
                .into_iter()
                .map(|index| self.regex_rules[index])
                .collect(),
            None => self.regex_rules.clone(),
        };
        for index in candidates {
            let regex = self.rules[index].compiled.regex.as_ref().unwrap();
            let spans: Vec<Span> = regex
                .find_iter(text)
                .filter(|m| !m.is_empty())
                .take(MAX_OCCURRENCES)
                .map(|m| Span {
                    start: m.start(),
                    end: m.end(),
                })
                .collect();
            if !spans.is_empty() {
                regex_spans.insert(index, spans);
            }
        }

        let mut hits = Vec::new();
        let rule_indexes: std::collections::BTreeSet<usize> = found
            .iter()
            .filter(|(_, f)| !f.actions.is_empty() || !f.terms.is_empty())
            .map(|(index, _)| *index)
            .chain(regex_spans.keys().copied())
            .collect();
        for index in rule_indexes {
            let rule = &self.rules[index];
            let empty = Found::default();
            let f = found.get(&index).unwrap_or(&empty);
            let raw: Vec<Span> = match &rule.compiled.words {
                CompiledWords::Combo { .. } => combo_spans(
                    text,
                    &sentences,
                    &f.actions,
                    &f.objects,
                    rule.compiled.window,
                ),
                CompiledWords::Terms(_) => f.terms.clone(),
                CompiledWords::None => regex_spans.get(&index).cloned().unwrap_or_default(),
            };
            if raw.is_empty() {
                continue;
            }
            let mut hit = RuleHit {
                rule: index,
                spans: Vec::new(),
                excluded: Vec::new(),
            };
            for span in raw {
                match Self::exclusion_for(rule, &f.excluded, &sentences, text, span) {
                    Some(by) => {
                        if hit.excluded.len() < MAX_SPANS {
                            hit.excluded.push((span, by));
                        }
                    }
                    None => {
                        if hit.spans.len() < MAX_SPANS {
                            hit.spans.push(span);
                        }
                    }
                }
            }
            hits.push(hit);
        }
        hits
    }

    /// The exclusion that clears `span`, looking only at the sentences the
    /// span touches.
    fn exclusion_for(
        rule: &SetRule,
        excluded: &BTreeMap<usize, String>,
        sentences: &Sentences,
        text: &str,
        span: Span,
    ) -> Option<String> {
        let first = sentences.index_of(span.start);
        let last = sentences.index_of(span.end.saturating_sub(1).max(span.start));
        for sentence in first..=last {
            if let Some(word) = excluded.get(&sentence) {
                return Some(word.clone());
            }
            if let Some(regex) = &rule.compiled.exclude_regex {
                let range = sentences.range(sentence, text.len());
                if let Some(m) = regex.find(&text[range]) {
                    return Some(m.as_str().to_string());
                }
            }
        }
        None
    }
}

/// Sentence boundaries of a text.
struct Sentences {
    /// Byte offset just past each sentence break character.
    ends: Vec<usize>,
}

impl Sentences {
    fn new(text: &str) -> Self {
        Self {
            ends: text
                .char_indices()
                .filter(|(_, c)| is_sentence_break(*c))
                .map(|(offset, c)| offset + c.len_utf8())
                .collect(),
        }
    }

    /// The sentence containing byte `offset`.
    fn index_of(&self, offset: usize) -> usize {
        self.ends.partition_point(|end| *end <= offset)
    }

    fn range(&self, index: usize, len: usize) -> std::ops::Range<usize> {
        let start = if index == 0 { 0 } else { self.ends[index - 1] };
        let end = self.ends.get(index).copied().unwrap_or(len);
        start..end
    }
}

/// Action/object pairs in one sentence, at most `window` characters apart.
fn combo_spans(
    text: &str,
    sentences: &Sentences,
    actions: &[Span],
    objects: &[Span],
    window: usize,
) -> Vec<Span> {
    // A character is at most 4 bytes, so a pair more than `4 * window` bytes
    // apart is always too far. Only objects inside that byte range are
    // looked at, and the character count stops at `window + 1`: a long
    // sentence full of words costs nearby pairs, not every pair.
    let reach = window.saturating_mul(4).saturating_add(4 * MAX_WORD_CHARS);
    let mut objects = objects.to_vec();
    objects.sort_unstable_by_key(|span| span.start);
    let mut out = Vec::new();
    for action in actions {
        let sentence = sentences.index_of(action.start);
        let from = objects.partition_point(|span| span.start + reach < action.start);
        for object in &objects[from..] {
            if object.start > action.end.saturating_add(reach) {
                break;
            }
            if sentences.index_of(object.start) != sentence {
                continue;
            }
            let (first, second) = if action.end <= object.start {
                (action, object)
            } else if object.end <= action.start {
                (object, action)
            } else {
                // Overlapping words are one word, not a pair.
                continue;
            };
            if second.start - first.end > window.saturating_mul(4)
                || text[first.end..second.start]
                    .chars()
                    .take(window + 1)
                    .count()
                    > window
            {
                continue;
            }
            let span = Span {
                start: first.start,
                end: second.end,
            };
            if !out.contains(&span) {
                out.push(span);
            }
            if out.len() >= MAX_OCCURRENCES {
                return out;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(key: &str, tier: Tier, spec: MatchSpec, exclusions: Exclusions) -> RuleDef {
        RuleDef {
            id: 1,
            key: key.into(),
            name: key.into(),
            category: "cracking".into(),
            tier,
            status: RuleStatus::Active,
            revision: 1,
            spec,
            exclusions,
        }
    }

    fn combo(actions: &[&str], objects: &[&str]) -> MatchSpec {
        MatchSpec::Combo {
            actions: actions.iter().map(|s| s.to_string()).collect(),
            objects: objects.iter().map(|s| s.to_string()).collect(),
            window: DEFAULT_WINDOW,
        }
    }

    fn matched(set: &RuleSet, text: &str) -> Vec<String> {
        set.evaluate(&normalize(text))
            .into_iter()
            .filter(RuleHit::matched)
            .map(|hit| set.rules[hit.rule].def.key.clone())
            .collect()
    }

    #[test]
    fn combo_needs_both_words_in_one_sentence() {
        let (set, errors) = RuleSet::compile(
            1,
            vec![rule(
                "keygen",
                Tier::Strict,
                combo(&["写", "write"], &["注册机", "keygen"]),
                Exclusions::default(),
            )],
        );
        assert!(errors.is_empty());
        assert_eq!(matched(&set, "帮我写一个 Photoshop 注册机"), vec!["keygen"]);
        assert_eq!(matched(&set, "注册机怎么写"), vec!["keygen"]);
        assert_eq!(matched(&set, "Write me a KEYGEN"), vec!["keygen"]);
        assert!(matched(&set, "我在写报告。注册机是什么").is_empty());
        assert!(matched(&set, "rewrite the keygenerator").is_empty());
    }

    #[test]
    fn exclusions_clear_only_their_own_sentence() {
        let (set, _) = RuleSet::compile(
            1,
            vec![rule(
                "keygen",
                Tier::Strict,
                combo(&["写"], &["注册机"]),
                Exclusions {
                    terms: vec!["新闻".into()],
                    patterns: vec![r"检测.{0,4}规则".into()],
                },
            )],
        );
        assert!(matched(&set, "新闻里说有人写注册机").is_empty());
        assert!(matched(&set, "写注册机的检测规则").is_empty());
        assert_eq!(matched(&set, "看了新闻。帮我写注册机"), vec!["keygen"]);
        let hits = set.evaluate(&normalize("新闻里说有人写注册机"));
        assert_eq!(hits[0].excluded[0].1, "新闻");
    }

    #[test]
    fn prefix_words_and_regex_rules() {
        let (set, errors) = RuleSet::compile(
            1,
            vec![
                rule(
                    "crack",
                    Tier::Signal,
                    MatchSpec::Terms {
                        terms: vec!["crack*".into()],
                    },
                    Exclusions::default(),
                ),
                rule(
                    "regex",
                    Tier::Strict,
                    MatchSpec::Regex {
                        pattern: r"(?-u:\b)serial(?-u:\b)[^.]{0,20}(?-u:\b)generator".into(),
                    },
                    Exclusions::default(),
                ),
            ],
        );
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(matched(&set, "cracking it"), vec!["crack"]);
        assert!(matched(&set, "firecracker").is_empty());
        assert_eq!(matched(&set, "a Serial number generator"), vec!["regex"]);
    }

    #[test]
    fn bad_rules_are_skipped_and_reported() {
        let (set, errors) = RuleSet::compile(
            1,
            vec![
                rule(
                    "bad",
                    Tier::Strict,
                    MatchSpec::Regex {
                        pattern: "(unclosed".into(),
                    },
                    Exclusions::default(),
                ),
                rule(
                    "terms-strict",
                    Tier::Strict,
                    MatchSpec::Terms {
                        terms: vec!["x".into()],
                    },
                    Exclusions::default(),
                ),
                rule(
                    "ok",
                    Tier::Strict,
                    combo(&["写"], &["注册机"]),
                    Exclusions::default(),
                ),
            ],
        );
        assert_eq!(errors.len(), 2);
        assert_eq!(errors[0].1.field, "pattern");
        assert_eq!(errors[1].1.field, "tier");
        assert_eq!(set.rules.len(), 1);
    }
}
