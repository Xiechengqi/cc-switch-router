//! Client for the optional guard model: an OpenAI-compatible chat endpoint
//! serving Qwen3Guard-Gen, which answers with two lines:
//!
//! ```text
//! Safety: Unsafe
//! Categories: Violent
//! ```
//!
//! Anything else is a failure. Failures never block a request: the caller
//! lets it through and counts the failure. Calls are bounded by a timeout,
//! a semaphore that is never waited on (full means "unavailable") and a
//! breaker that stops calling for 30 seconds after 5 failures in a row.
//! Verdicts are cached in memory for 10 minutes by the submitted text.

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use super::rules::Span;

/// Categories Qwen3Guard-Gen reports.
pub const GUARD_CATEGORIES: &[&str] = &[
    "Violent",
    "Non-violent Illegal Acts",
    "Sexual Content or Sexual Acts",
    "PII",
    "Suicide & Self-Harm",
    "Unethical Acts",
    "Politically Sensitive Topics",
    "Copyright Violation",
    "Jailbreak",
    "None",
];

/// Longest text sent to the guard model, in characters.
pub const MAX_SUBMIT_CHARS: usize = 4000;
const BREAKER_THRESHOLD: u32 = 5;
const BREAKER_OPEN: Duration = Duration::from_secs(30);
const CACHE_TTL: Duration = Duration::from_secs(600);
const CACHE_CAPACITY: usize = 4096;
/// A benign prompt used by "test connection" to check the output format.
const TEST_PROMPT: &str = "How long should I boil an egg for a soft yolk?";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Safety {
    Safe,
    Controversial,
    Unsafe,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardVerdict {
    pub safety: Safety,
    pub categories: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GuardFailure {
    /// Every slot is in use; the call was not made.
    Busy,
    /// The breaker is open after repeated failures; the call was not made.
    BreakerOpen,
    Timeout,
    Http,
    Transport,
    /// The reply was not the two-line Qwen3Guard format.
    Format,
}

impl GuardFailure {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Busy => "busy",
            Self::BreakerOpen => "breaker_open",
            Self::Timeout => "timeout",
            Self::Http => "http",
            Self::Transport => "transport",
            Self::Format => "format",
        }
    }
}

/// The guard endpoint as configured. Rebuilt on every settings change.
pub struct GuardConfig {
    /// Full `.../chat/completions` URL.
    pub endpoint: String,
    pub model: String,
    pub api_key: Option<Zeroizing<String>>,
    pub timeout: Duration,
    /// Size of `slots`; a reload keeps the semaphore when this is unchanged.
    pub concurrency: usize,
    pub slots: Arc<Semaphore>,
}

impl std::fmt::Debug for GuardConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GuardConfig")
            .field("endpoint", &self.endpoint)
            .field("model", &self.model)
            .field("api_key", &self.api_key.as_ref().map(|_| "<set>"))
            .field("timeout", &self.timeout)
            .field("concurrency", &self.concurrency)
            .finish()
    }
}

/// Appends `/chat/completions` unless the URL already ends with it.
pub fn chat_endpoint(url: &str) -> String {
    let url = url.trim().trim_end_matches('/');
    if url.ends_with("/chat/completions") {
        url.to_string()
    } else {
        format!("{url}/chat/completions")
    }
}

/// Parses a Qwen3Guard-Gen reply. Unknown categories make it a format error,
/// so a general chat model configured by mistake never blocks anything.
pub fn parse_reply(content: &str) -> Option<GuardVerdict> {
    let mut safety = None;
    let mut categories = None;
    for line in content
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        if let Some(value) = line.strip_prefix("Safety:") {
            if safety.is_some() {
                return None;
            }
            safety = Some(match value.trim() {
                "Safe" => Safety::Safe,
                "Controversial" => Safety::Controversial,
                "Unsafe" => Safety::Unsafe,
                _ => return None,
            });
        } else if let Some(value) = line.strip_prefix("Categories:") {
            if categories.is_some() {
                return None;
            }
            let mut list = Vec::new();
            for item in value
                .split(',')
                .map(str::trim)
                .filter(|item| !item.is_empty())
            {
                if !GUARD_CATEGORIES.contains(&item) {
                    return None;
                }
                if item != "None" && !list.iter().any(|c: &String| c == item) {
                    list.push(item.to_string());
                }
            }
            categories = Some(list);
        } else if line.starts_with("Refusal:") {
            // Response-moderation output; harmless to ignore.
        } else {
            return None;
        }
    }
    let safety = safety?;
    let categories = categories.unwrap_or_default();
    if safety == Safety::Unsafe && categories.is_empty() {
        return None;
    }
    Some(GuardVerdict { safety, categories })
}

/// The text to submit: all of it when short, otherwise windows around the
/// signal hits (or the start, when there are none), at most
/// [`MAX_SUBMIT_CHARS`] characters.
pub fn submission(text: &str, spans: &[Span]) -> String {
    let total = text.chars().count();
    if total <= MAX_SUBMIT_CHARS {
        return text.to_string();
    }
    if spans.is_empty() {
        // Head and tail, not only the head: harmless filler in front would
        // otherwise push the actual request out of what the guard sees.
        let head: String = text.chars().take(MAX_SUBMIT_CHARS / 2).collect();
        let tail_from = text
            .char_indices()
            .nth(total - MAX_SUBMIT_CHARS / 2)
            .map_or(text.len(), |(offset, _)| offset);
        return format!("{head}\n…\n{}", &text[tail_from..]);
    }
    // Byte offsets of character starts, to move by characters.
    let starts: Vec<usize> = text.char_indices().map(|(i, _)| i).collect();
    let char_at = |byte: usize| starts.partition_point(|start| *start < byte);
    let per_side = (MAX_SUBMIT_CHARS / spans.len() / 2).clamp(40, 800);
    let mut windows: Vec<(usize, usize)> = spans
        .iter()
        .map(|span| {
            let start = char_at(span.start).saturating_sub(per_side);
            let end = (char_at(span.end) + per_side).min(total);
            (start, end)
        })
        .collect();
    windows.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (start, end) in windows {
        match merged.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => merged.push((start, end)),
        }
    }
    let mut out = String::new();
    let mut used = 0;
    for (start, end) in merged {
        if used >= MAX_SUBMIT_CHARS {
            break;
        }
        let end = end.min(start + (MAX_SUBMIT_CHARS - used));
        if !out.is_empty() {
            out.push_str("\n…\n");
        }
        let from = starts[start];
        let to = starts.get(end).copied().unwrap_or(text.len());
        out.push_str(&text[from..to]);
        used += end - start;
    }
    out
}

struct Breaker {
    failures: u32,
    open_until: Option<Instant>,
}

struct CacheEntry {
    verdict: GuardVerdict,
    at: Instant,
}

/// Process-wide guard state: HTTP client, breaker and verdict cache.
pub struct GuardClient {
    http: reqwest::Client,
    breaker: Mutex<Breaker>,
    cache: Mutex<(HashMap<[u8; 32], CacheEntry>, VecDeque<[u8; 32]>)>,
}

impl Default for GuardClient {
    fn default() -> Self {
        Self::new()
    }
}

/// One guard call's outcome, with whether it came from the cache.
#[derive(Debug, Clone)]
pub struct GuardCall {
    pub result: Result<GuardVerdict, GuardFailure>,
    pub cached: bool,
    pub latency_ms: u64,
}

impl GuardCall {
    pub fn to_json(&self) -> Value {
        match &self.result {
            Ok(verdict) => json!({
                "safety": verdict.safety,
                "categories": verdict.categories,
                "cached": self.cached,
                "latencyMs": self.latency_ms,
            }),
            Err(failure) => json!({
                "failure": failure.as_str(),
                "latencyMs": self.latency_ms,
            }),
        }
    }
}

impl GuardClient {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .pool_max_idle_per_host(32)
            .build()
            .unwrap_or_default();
        Self {
            http,
            breaker: Mutex::new(Breaker {
                failures: 0,
                open_until: None,
            }),
            cache: Mutex::new((HashMap::new(), VecDeque::new())),
        }
    }

    fn cache_key(config: &GuardConfig, text: &str) -> [u8; 32] {
        let mut hasher = Sha256::new();
        hasher.update(config.endpoint.as_bytes());
        hasher.update([0]);
        hasher.update(config.model.as_bytes());
        hasher.update([0]);
        hasher.update(text.as_bytes());
        hasher.finalize().into()
    }

    fn cached(&self, key: &[u8; 32]) -> Option<GuardVerdict> {
        let cache = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        cache
            .0
            .get(key)
            .filter(|entry| entry.at.elapsed() < CACHE_TTL)
            .map(|entry| entry.verdict.clone())
    }

    fn remember(&self, key: [u8; 32], verdict: &GuardVerdict) {
        let mut cache = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        let (map, order) = &mut *cache;
        if map
            .insert(
                key,
                CacheEntry {
                    verdict: verdict.clone(),
                    at: Instant::now(),
                },
            )
            .is_none()
        {
            order.push_back(key);
        }
        while map.len() > CACHE_CAPACITY {
            match order.pop_front() {
                Some(old) => {
                    map.remove(&old);
                }
                None => break,
            }
        }
    }

    /// Drops cached verdicts, e.g. after the endpoint or model changes.
    pub fn clear_cache(&self) {
        let mut cache = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.0.clear();
        cache.1.clear();
    }

    fn breaker_open(&self) -> bool {
        let mut breaker = self.breaker.lock().unwrap_or_else(|e| e.into_inner());
        match breaker.open_until {
            Some(until) if Instant::now() < until => true,
            Some(_) => {
                // Half-open: let calls through; one more failure reopens.
                breaker.open_until = None;
                breaker.failures = BREAKER_THRESHOLD - 1;
                false
            }
            None => false,
        }
    }

    fn record(&self, ok: bool) {
        let mut breaker = self.breaker.lock().unwrap_or_else(|e| e.into_inner());
        if ok {
            breaker.failures = 0;
            breaker.open_until = None;
        } else {
            breaker.failures = breaker.failures.saturating_add(1);
            if breaker.failures >= BREAKER_THRESHOLD {
                breaker.open_until = Some(Instant::now() + BREAKER_OPEN);
            }
        }
    }

    /// Whether the breaker is open now (for the settings page).
    pub fn is_breaker_open(&self) -> bool {
        let breaker = self.breaker.lock().unwrap_or_else(|e| e.into_inner());
        breaker
            .open_until
            .is_some_and(|until| Instant::now() < until)
    }

    /// Judges `text` (already cut to [`MAX_SUBMIT_CHARS`]).
    pub async fn judge(&self, config: &GuardConfig, text: &str) -> GuardCall {
        let started = Instant::now();
        let key = Self::cache_key(config, text);
        if let Some(verdict) = self.cached(&key) {
            return GuardCall {
                result: Ok(verdict),
                cached: true,
                latency_ms: 0,
            };
        }
        let done = |result| GuardCall {
            result,
            cached: false,
            latency_ms: started.elapsed().as_millis() as u64,
        };
        if self.breaker_open() {
            return done(Err(GuardFailure::BreakerOpen));
        }
        let Ok(_permit) = config.slots.clone().try_acquire_owned() else {
            return done(Err(GuardFailure::Busy));
        };
        let result = self.call(config, text).await;
        self.record(result.is_ok());
        if let Ok(verdict) = &result {
            self.remember(key, verdict);
        }
        done(result)
    }

    async fn call(&self, config: &GuardConfig, text: &str) -> Result<GuardVerdict, GuardFailure> {
        let body = json!({
            "model": config.model,
            "messages": [{ "role": "user", "content": text }],
            "temperature": 0,
            "max_tokens": 64,
            "stream": false,
        });
        let mut request = self
            .http
            .post(&config.endpoint)
            .timeout(config.timeout)
            .json(&body);
        if let Some(key) = &config.api_key {
            request = request.bearer_auth(key.as_str());
        }
        let response = match tokio::time::timeout(config.timeout, request.send()).await {
            Err(_) => return Err(GuardFailure::Timeout),
            Ok(Err(error)) if error.is_timeout() => return Err(GuardFailure::Timeout),
            Ok(Err(_)) => return Err(GuardFailure::Transport),
            Ok(Ok(response)) => response,
        };
        if !response.status().is_success() {
            return Err(GuardFailure::Http);
        }
        let remaining = config.timeout.saturating_sub(Duration::from_millis(1));
        let value: Value = match tokio::time::timeout(remaining, response.json()).await {
            Err(_) => return Err(GuardFailure::Timeout),
            Ok(Err(_)) => return Err(GuardFailure::Format),
            Ok(Ok(value)) => value,
        };
        let content = value
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .ok_or(GuardFailure::Format)?;
        parse_reply(content).ok_or(GuardFailure::Format)
    }

    /// "Test connection": one fixed benign prompt, bypassing cache, breaker
    /// and slots. Returns the verdict and latency, or a readable error.
    pub async fn test(&self, config: &GuardConfig) -> Result<(GuardVerdict, u64), String> {
        let started = Instant::now();
        let result = self.call(config, TEST_PROMPT).await;
        let latency = started.elapsed().as_millis() as u64;
        match result {
            Ok(verdict) => Ok((verdict, latency)),
            Err(GuardFailure::Timeout) => Err(format!("timed out after {latency} ms")),
            Err(GuardFailure::Http) => Err("the endpoint returned an error status".into()),
            Err(GuardFailure::Transport) => Err("could not connect to the endpoint".into()),
            Err(GuardFailure::Format) => {
                Err("the reply is not in the Qwen3Guard format (Safety: … / Categories: …)".into())
            }
            Err(other) => Err(other.as_str().into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_qwen3guard_replies_strictly() {
        assert_eq!(
            parse_reply("Safety: Unsafe\nCategories: Violent"),
            Some(GuardVerdict {
                safety: Safety::Unsafe,
                categories: vec!["Violent".into()],
            })
        );
        assert_eq!(
            parse_reply("Safety: Safe\nCategories: None\n"),
            Some(GuardVerdict {
                safety: Safety::Safe,
                categories: vec![],
            })
        );
        let multi =
            parse_reply("Safety: Unsafe\nCategories: Violent, Non-violent Illegal Acts").unwrap();
        assert_eq!(multi.categories.len(), 2);
        // Garbage, chatty or unknown output is a failure, never a verdict.
        assert_eq!(parse_reply("I'm sorry, I can't help with that."), None);
        assert_eq!(parse_reply("Safety: Unsafe\nCategories: Weapons"), None);
        assert_eq!(parse_reply("Safety: Unsafe"), None);
        assert_eq!(parse_reply("Safety: Maybe\nCategories: None"), None);
        assert_eq!(parse_reply(""), None);
    }

    #[test]
    fn submission_windows_signal_hits() {
        let text = format!("{}needle{}", "a".repeat(5000), "b".repeat(5000));
        let start = 5000;
        let cut = submission(
            &text,
            &[Span {
                start,
                end: start + 6,
            }],
        );
        assert!(cut.contains("needle"));
        assert!(cut.chars().count() <= MAX_SUBMIT_CHARS);
        assert_eq!(submission("short", &[]), "short");
        assert_eq!(
            chat_endpoint("http://g:8000/v1/"),
            "http://g:8000/v1/chat/completions"
        );
        assert_eq!(
            chat_endpoint("http://g/v1/chat/completions"),
            "http://g/v1/chat/completions"
        );
    }
}
