//! Request moderation: local rules plus an optional guard model decide
//! whether an inbound inference request is let through, recorded or
//! blocked. See docs/router-request-moderation-plan.md.
//!
//! The request path only reads an immutable [`Snapshot`] (settings,
//! categories, compiled rules) that is swapped whole on every change, so a
//! bad edit never half-applies and matching takes no locks beyond one
//! `RwLock` read.

pub mod api;
pub mod builtin;
pub mod events;
pub mod guard;
pub mod hook;
pub mod input;
pub mod manage;
pub mod normalize;
pub mod redact;
pub mod rules;
pub mod samples;
pub mod store;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use self::guard::{GuardClient, GuardConfig, GuardFailure, Safety};
use self::input::Extracted;
use self::rules::{RuleHit, RuleSet, RuleStatus, Span, Tier};
use self::store::{CategoryRow, DailyCount, NewEvent, NewHit, SettingsRow};
use crate::error::AppError;
use crate::secret_ring::{KeyRingSpec, SecretRing};
use crate::store::AppStore;

pub const KEY_RING: KeyRingSpec = KeyRingSpec {
    label: "request moderation",
    key_file: "request-moderation-master-key",
    ring_env: "TOKENSWITCH_ROUTER_REQUEST_MODERATION_MASTER_KEYS",
    single_env: "TOKENSWITCH_ROUTER_REQUEST_MODERATION_MASTER_KEY",
};
pub const GUARD_KEY_AAD: &str = "request-moderation-guard-key:v1";
const CONTENT_TAG_DOMAIN: &str = "moderation-content:v1";
/// Observed and trial events kept per rule per UTC day.
pub const DAILY_EVENT_CAP: i64 = 200;
/// Rule id the guard model's hits are counted under.
pub const GUARD_RULE_ID: i64 = 0;
const FLUSH_INTERVAL: Duration = Duration::from_secs(30);

pub fn evidence_aad(request_id: &str) -> String {
    format!("request-moderation-evidence:v1:{request_id}")
}

pub fn sample_aad(category: &str) -> String {
    format!("request-moderation-sample:v1:{category}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Off,
    Observe,
    Enforce,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Observe => "observe",
            Self::Enforce => "enforce",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "off" => Some(Self::Off),
            "observe" => Some(Self::Observe),
            "enforce" => Some(Self::Enforce),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CategoryMode {
    Inherit,
    Observe,
    Enforce,
}

impl CategoryMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Inherit => "inherit",
            Self::Observe => "observe",
            Self::Enforce => "enforce",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "inherit" => Some(Self::Inherit),
            "observe" => Some(Self::Observe),
            "enforce" => Some(Self::Enforce),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GuardScope {
    /// Only requests with a signal-rule hit go to the guard model.
    Signal,
    /// Every request without a strict hit goes to the guard model.
    All,
}

impl GuardScope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Signal => "signal",
            Self::All => "all",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "signal" => Some(Self::Signal),
            "all" => Some(Self::All),
            _ => None,
        }
    }
}

/// Which entrance a request came through.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ingress {
    Share,
    Unified,
    Image,
    Gateway,
}

impl Ingress {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Share => "share",
            Self::Unified => "unified",
            Self::Image => "image",
            Self::Gateway => "gateway",
        }
    }
}

/// One inbound request to judge.
#[derive(Debug, Clone, Copy)]
pub struct ModerationRequest<'a> {
    /// The ingress request id; stable across unified-API candidates.
    pub request_id: &'a str,
    pub ingress: Ingress,
    pub method: &'a str,
    pub path: &'a str,
    pub content_type: Option<&'a str>,
    pub body: &'a [u8],
    pub model: Option<&'a str>,
    pub user_id: Option<&'a str>,
    pub gateway_id: Option<&'a str>,
    pub share_id: Option<&'a str>,
    pub share_name: Option<&'a str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Allow,
    Block(Block),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Block {
    pub request_id: String,
    pub category: String,
    pub category_name: String,
    /// `rule` or `model`.
    pub source: &'static str,
}

/// Everything the request path reads, swapped whole on every change.
pub struct Snapshot {
    pub settings: SettingsRow,
    pub guard: Option<Arc<GuardConfig>>,
    /// The stored guard key could not be decrypted.
    pub guard_key_error: Option<String>,
    pub categories: Vec<CategoryRow>,
    pub rules: RuleSet,
    /// Rule id → compile or parse error, for the admin view.
    pub rule_errors: HashMap<i64, String>,
}

impl Snapshot {
    fn empty() -> Self {
        Self {
            settings: SettingsRow {
                mode: Mode::Off,
                guard_url: String::new(),
                guard_model: String::new(),
                guard_key: None,
                guard_scope: GuardScope::Signal,
                guard_timeout_ms: 1500,
                guard_concurrency: 16,
                ruleset_version: 0,
                revision: 0,
                updated_by: None,
                updated_ms: 0,
            },
            guard: None,
            guard_key_error: None,
            categories: Vec::new(),
            rules: RuleSet::default(),
            rule_errors: HashMap::new(),
        }
    }

    pub fn category(&self, key: &str) -> Option<&CategoryRow> {
        self.categories.iter().find(|category| category.key == key)
    }

    /// The mode a category runs in: off when moderation is off, otherwise
    /// its own mode or the global one.
    pub fn effective_mode(&self, category: &str) -> Mode {
        let global = self.settings.mode;
        if global == Mode::Off {
            return Mode::Off;
        }
        match self.category(category).map(|c| c.mode) {
            Some(CategoryMode::Observe) => Mode::Observe,
            Some(CategoryMode::Enforce) => Mode::Enforce,
            Some(CategoryMode::Inherit) | None => global,
        }
    }

    fn category_name(&self, key: &str) -> String {
        self.category(key)
            .map(|c| c.name.clone())
            .unwrap_or_else(|| key.to_string())
    }
}

/// Counters for the settings page and alerting. Monotonic since start.
#[derive(Default)]
pub struct Metrics {
    pub checked: AtomicU64,
    pub skipped: AtomicU64,
    pub eval_micros: AtomicU64,
    pub signal_only: AtomicU64,
    pub guard_calls: AtomicU64,
    pub guard_cache_hits: AtomicU64,
    pub guard_unsafe: AtomicU64,
    pub guard_failures: [AtomicU64; 6],
    pub blocked: AtomicU64,
    pub observed: AtomicU64,
    pub events_capped: AtomicU64,
    pub event_write_failures: AtomicU64,
}

const FAILURES: [GuardFailure; 6] = [
    GuardFailure::Busy,
    GuardFailure::BreakerOpen,
    GuardFailure::Timeout,
    GuardFailure::Http,
    GuardFailure::Transport,
    GuardFailure::Format,
];

impl Metrics {
    fn bump(counter: &AtomicU64) {
        counter.fetch_add(1, Ordering::Relaxed);
    }

    fn failure(&self, failure: GuardFailure) {
        if let Some(index) = FAILURES.iter().position(|f| *f == failure) {
            Self::bump(&self.guard_failures[index]);
        }
    }

    pub fn to_json(&self) -> Value {
        let load = |counter: &AtomicU64| counter.load(Ordering::Relaxed);
        let checked = load(&self.checked);
        let failures: serde_json::Map<String, Value> = FAILURES
            .iter()
            .zip(&self.guard_failures)
            .map(|(failure, counter)| (failure.as_str().to_string(), json!(load(counter))))
            .collect();
        json!({
            "checked": checked,
            "skipped": load(&self.skipped),
            "avgEvalMicros": if checked == 0 { 0 } else { load(&self.eval_micros) / checked },
            "signalOnly": load(&self.signal_only),
            "guardCalls": load(&self.guard_calls),
            "guardCacheHits": load(&self.guard_cache_hits),
            "guardUnsafe": load(&self.guard_unsafe),
            "guardFailures": failures,
            "blocked": load(&self.blocked),
            "observed": load(&self.observed),
            "eventsCapped": load(&self.events_capped),
            "eventWriteFailures": load(&self.event_write_failures),
        })
    }
}

struct EventCap {
    day: String,
    counts: HashMap<i64, i64>,
}

/// What a judged request produces.
struct Outcome {
    blocked: bool,
    mode: Mode,
    source: &'static str,
    category: String,
    /// The rule the event is attributed to (cap and daily counts).
    primary_rule: i64,
    guard_json: Option<Value>,
    submitted: Option<String>,
}

pub struct ModerationRuntime {
    ring: SecretRing,
    state: RwLock<Arc<Snapshot>>,
    guard: GuardClient,
    daily: Mutex<HashMap<(i64, String), DailyCount>>,
    event_cap: Mutex<EventCap>,
    reload_lock: tokio::sync::Mutex<()>,
    pub metrics: Metrics,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

impl ModerationRuntime {
    pub fn new(ring: SecretRing) -> Self {
        Self {
            ring,
            state: RwLock::new(Arc::new(Snapshot::empty())),
            guard: GuardClient::new(),
            daily: Mutex::new(HashMap::new()),
            event_cap: Mutex::new(EventCap {
                day: String::new(),
                counts: HashMap::new(),
            }),
            reload_lock: tokio::sync::Mutex::new(()),
            metrics: Metrics::default(),
        }
    }

    #[cfg(test)]
    pub fn for_test() -> Self {
        Self::new(SecretRing::for_test_ring("request moderation", &[(1, 7)]))
    }

    pub fn ring(&self) -> &SecretRing {
        &self.ring
    }

    pub fn guard_client(&self) -> &GuardClient {
        &self.guard
    }

    pub fn snapshot(&self) -> Arc<Snapshot> {
        self.state.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Syncs the built-in rules, then loads everything. Called at startup.
    pub async fn start(&self, store: &AppStore) -> Result<(), AppError> {
        {
            let conn = store.conn.lock().await;
            store::sync_builtin_rules(&conn, now_ms())?;
        }
        self.reload(store).await
    }

    /// Rebuilds the snapshot from the database and swaps it in. Rules that
    /// fail to compile are skipped and their error is stored.
    pub async fn reload(&self, store: &AppStore) -> Result<(), AppError> {
        let _guard = self.reload_lock.lock().await;
        let today = store::day_of(now_ms());
        let (settings, categories, rows, events_today) = {
            let conn = store.conn.lock().await;
            (
                store::load_settings(&conn)?,
                store::load_categories(&conn)?,
                store::load_rules(&conn)?,
                store::events_on_day(&conn, &today)?,
            )
        };
        let previous = self.snapshot();

        let mut rule_errors = HashMap::new();
        let mut defs = Vec::with_capacity(rows.len());
        for row in &rows {
            match &row.parse_error {
                Some(error) => {
                    rule_errors.insert(row.def.id, error.clone());
                }
                None => defs.push(row.def.clone()),
            }
        }
        let version = settings.ruleset_version;
        let (rules, errors) = tokio::task::spawn_blocking(move || RuleSet::compile(version, defs))
            .await
            .map_err(|error| AppError::Internal(format!("compile moderation rules: {error}")))?;
        for (def, error) in errors {
            rule_errors.insert(def.id, error.to_string());
        }
        let stored: HashMap<i64, String> = rows
            .iter()
            .filter_map(|row| row.compile_error.clone().map(|e| (row.def.id, e)))
            .collect();
        if stored != rule_errors {
            let list: Vec<(i64, String)> =
                rule_errors.iter().map(|(id, e)| (*id, e.clone())).collect();
            let conn = store.conn.lock().await;
            store::set_compile_errors(&conn, &list)?;
        }
        for (id, error) in &rule_errors {
            tracing::warn!(rule_id = id, %error, "request moderation rule skipped");
        }

        let (guard, guard_key_error) = self.guard_config(&settings, previous.guard.as_deref());
        let same_endpoint = match (&guard, &previous.guard) {
            (Some(new), Some(old)) => new.endpoint == old.endpoint && new.model == old.model,
            (None, None) => true,
            _ => false,
        };
        if !same_endpoint {
            self.guard.clear_cache();
        }

        {
            let mut cap = self.event_cap.lock().unwrap_or_else(|e| e.into_inner());
            if cap.day != today {
                cap.day = today;
                cap.counts = events_today;
            }
        }
        let snapshot = Snapshot {
            settings,
            guard,
            guard_key_error,
            categories,
            rules,
            rule_errors,
        };
        *self.state.write().unwrap_or_else(|e| e.into_inner()) = Arc::new(snapshot);
        Ok(())
    }

    fn guard_config(
        &self,
        settings: &SettingsRow,
        previous: Option<&GuardConfig>,
    ) -> (Option<Arc<GuardConfig>>, Option<String>) {
        let url = settings.guard_url.trim();
        let model = settings.guard_model.trim();
        if url.is_empty() || model.is_empty() {
            return (None, None);
        }
        let mut key_error = None;
        let api_key = match &settings.guard_key {
            Some((ciphertext, nonce, version)) => {
                match self.ring.open(ciphertext, nonce, GUARD_KEY_AAD, *version) {
                    Ok(key) => Some(key),
                    Err(error) => {
                        tracing::warn!(%error, "request moderation guard key unreadable");
                        key_error = Some(error.to_string());
                        None
                    }
                }
            }
            None => None,
        };
        let concurrency = usize::try_from(settings.guard_concurrency.clamp(1, 256)).unwrap_or(16);
        // Keep the semaphore (and its in-flight permits) when the limit is
        // unchanged.
        let slots = match previous {
            Some(old) if old.concurrency == concurrency => old.slots.clone(),
            _ => Arc::new(Semaphore::new(concurrency)),
        };
        let config = GuardConfig {
            endpoint: guard::chat_endpoint(url),
            model: model.to_string(),
            api_key,
            timeout: Duration::from_millis(
                u64::try_from(settings.guard_timeout_ms.clamp(200, 10_000)).unwrap_or(1500),
            ),
            concurrency,
            slots,
        };
        (Some(Arc::new(config)), key_error)
    }

    /// A guard config from unsaved form values, for "test connection".
    pub fn draft_guard_config(
        url: &str,
        model: &str,
        api_key: Option<Zeroizing<String>>,
        timeout_ms: i64,
    ) -> GuardConfig {
        GuardConfig {
            endpoint: guard::chat_endpoint(url),
            model: model.trim().to_string(),
            api_key,
            timeout: Duration::from_millis(
                u64::try_from(timeout_ms.clamp(200, 10_000)).unwrap_or(1500),
            ),
            concurrency: 1,
            slots: Arc::new(Semaphore::new(1)),
        }
    }

    fn count(&self, rule_id: i64, day: &str, update: impl FnOnce(&mut DailyCount)) {
        let mut daily = self.daily.lock().unwrap_or_else(|e| e.into_inner());
        update(daily.entry((rule_id, day.to_string())).or_default());
    }

    /// Takes one of a rule's daily observed-event slots.
    fn take_event_slot(&self, rule_id: i64, day: &str) -> bool {
        let mut cap = self.event_cap.lock().unwrap_or_else(|e| e.into_inner());
        if cap.day != day {
            cap.day = day.to_string();
            cap.counts.clear();
        }
        let used = cap.counts.entry(rule_id).or_default();
        if *used >= DAILY_EVENT_CAP {
            return false;
        }
        *used += 1;
        true
    }

    /// Judges one request. Never fails: anything that goes wrong lets the
    /// request through.
    pub async fn moderate(
        self: &Arc<Self>,
        store: &AppStore,
        request: ModerationRequest<'_>,
    ) -> Verdict {
        let snap = self.snapshot();
        if snap.settings.mode == Mode::Off {
            return Verdict::Allow;
        }
        let started = Instant::now();
        let (text, mut coverage) = match input::extract(
            request.method,
            request.path,
            request.content_type,
            request.body,
        ) {
            Extracted::Skip => {
                Metrics::bump(&self.metrics.skipped);
                return Verdict::Allow;
            }
            Extracted::Text { text, coverage } => (text, coverage),
        };
        if text.trim().is_empty() {
            Metrics::bump(&self.metrics.skipped);
            return Verdict::Allow;
        }
        let (text, truncated) = normalize::truncate_head_tail(&text);
        coverage.truncated |= truncated;
        let norm = normalize::normalize(&text);
        drop(text);
        let hits: Vec<RuleHit> = snap
            .rules
            .evaluate(&norm)
            .into_iter()
            .filter(RuleHit::matched)
            .collect();
        Metrics::bump(&self.metrics.checked);
        self.metrics
            .eval_micros
            .fetch_add(started.elapsed().as_micros() as u64, Ordering::Relaxed);

        let created_ms = now_ms();
        let day = store::day_of(created_ms);
        let def = |hit: &RuleHit| &snap.rules.rules[hit.rule].def;
        for hit in &hits {
            self.count(def(hit).id, &day, |c| c.hits += 1);
        }
        let of = |tier: Option<Tier>, status: RuleStatus| -> Vec<&RuleHit> {
            hits.iter()
                .filter(|h| def(h).status == status && tier.is_none_or(|t| def(h).tier == t))
                .collect()
        };
        let strict = of(Some(Tier::Strict), RuleStatus::Active);
        let signal = of(Some(Tier::Signal), RuleStatus::Active);
        let trial = of(None, RuleStatus::Trial);

        let mut outcome: Option<Outcome> = None;
        if let Some(first) = strict.first() {
            // A strict rule in an enforcing category decides alone; the guard
            // model is not asked.
            let enforcing = strict
                .iter()
                .find(|h| snap.effective_mode(&def(h).category) == Mode::Enforce);
            let (hit, blocked) = match enforcing {
                Some(hit) => (*hit, true),
                None => (*first, false),
            };
            outcome = Some(Outcome {
                blocked,
                mode: snap.effective_mode(&def(hit).category),
                source: "rule",
                category: def(hit).category.clone(),
                primary_rule: def(hit).id,
                guard_json: None,
                submitted: None,
            });
        }
        // A strict hit that only observes must not switch the guard off: an
        // observe-only rule would otherwise shield everything the guard
        // would block in an enforcing category.
        let strict_blocks = outcome.as_ref().is_some_and(|o| o.blocked);
        if !strict_blocks
            && let Some(config) = snap
                .guard
                .as_ref()
                .filter(|_| !signal.is_empty() || snap.settings.guard_scope == GuardScope::All)
        {
            let spans: Vec<Span> = signal
                .iter()
                .flat_map(|h| h.spans.iter().copied())
                .collect();
            let submitted = guard::submission(&norm, &spans);
            let call = self.guard.judge(config, &submitted).await;
            if call.cached {
                Metrics::bump(&self.metrics.guard_cache_hits);
            } else {
                Metrics::bump(&self.metrics.guard_calls);
            }
            match &call.result {
                Ok(verdict) if verdict.safety == Safety::Unsafe => {
                    Metrics::bump(&self.metrics.guard_unsafe);
                    self.count(GUARD_RULE_ID, &day, |c| c.hits += 1);
                    let mapped: Vec<&CategoryRow> = snap
                        .categories
                        .iter()
                        .filter(|c| {
                            c.guard_category
                                .as_deref()
                                .is_some_and(|g| verdict.categories.iter().any(|v| v == g))
                        })
                        .collect();
                    let blocking = mapped.iter().find(|c| {
                        c.model_blockable && snap.effective_mode(&c.key) == Mode::Enforce
                    });
                    let (category, blocked) = match (blocking, mapped.first()) {
                        (Some(c), _) => (c.key.clone(), true),
                        (None, Some(c)) => (c.key.clone(), false),
                        (None, None) => (
                            signal
                                .first()
                                .map(|h| def(h).category.clone())
                                .unwrap_or_else(|| "other".to_string()),
                            false,
                        ),
                    };
                    // An observing strict hit keeps its (rule) evidence
                    // unless the guard blocks.
                    if blocked || outcome.is_none() {
                        outcome = Some(Outcome {
                            blocked,
                            mode: snap.effective_mode(&category),
                            source: "model",
                            category,
                            primary_rule: GUARD_RULE_ID,
                            guard_json: Some(call.to_json()),
                            submitted: Some(submitted),
                        });
                    }
                }
                Ok(_) => {}
                Err(failure) => self.metrics.failure(*failure),
            }
        } else if !strict_blocks && !signal.is_empty() && outcome.is_none() {
            Metrics::bump(&self.metrics.signal_only);
        }
        if outcome.is_none()
            && let Some(first) = trial.first()
        {
            outcome = Some(Outcome {
                blocked: false,
                mode: snap.settings.mode,
                source: "trial",
                category: def(first).category.clone(),
                primary_rule: def(first).id,
                guard_json: None,
                submitted: None,
            });
        }
        let Some(outcome) = outcome else {
            return Verdict::Allow;
        };
        if !outcome.blocked && !self.take_event_slot(outcome.primary_rule, &day) {
            Metrics::bump(&self.metrics.events_capped);
            return Verdict::Allow;
        }
        self.count(outcome.primary_rule, &day, |c| {
            c.events += 1;
            if outcome.blocked {
                c.blocks += 1;
            }
        });
        if outcome.blocked {
            Metrics::bump(&self.metrics.blocked);
        } else {
            Metrics::bump(&self.metrics.observed);
        }

        let hit_spans: Vec<(i64, Vec<Span>)> =
            hits.iter().map(|h| (def(h).id, h.spans.clone())).collect();
        let evidence = if hit_spans.is_empty() {
            outcome
                .submitted
                .as_deref()
                .map(redact::build_from_submission)
        } else {
            Some(redact::build(&norm, &hit_spans))
        };
        let evidence = evidence.and_then(|evidence| {
            let json = serde_json::to_string(&evidence).ok()?;
            match self.ring.seal(&json, &evidence_aad(request.request_id)) {
                Ok((ciphertext, nonce)) => Some((ciphertext, nonce, self.ring.version)),
                Err(error) => {
                    tracing::warn!(%error, "seal request moderation evidence failed");
                    None
                }
            }
        });
        let event = NewEvent {
            request_id: request.request_id.to_string(),
            created_ms,
            mode: outcome.mode,
            blocked: outcome.blocked,
            source: outcome.source,
            category: outcome.category.clone(),
            ingress: request.ingress.as_str(),
            method: request.method.to_ascii_uppercase(),
            path: request.path.chars().take(512).collect(),
            model: request.model.map(|m| m.chars().take(200).collect()),
            user_id: request.user_id.map(str::to_string),
            gateway_id: request.gateway_id.map(str::to_string),
            share_id: request.share_id.map(str::to_string),
            share_name: request.share_name.map(str::to_string),
            ruleset_version: snap.rules.version,
            coverage_json: serde_json::to_string(&coverage).unwrap_or_else(|_| "{}".into()),
            guard_json: outcome.guard_json.as_ref().map(Value::to_string),
            content_tags: self.ring.lookup_tags(CONTENT_TAG_DOMAIN, &norm),
            countable: request.ingress != Ingress::Gateway,
            hits: hits
                .iter()
                .map(|h| NewHit {
                    rule_id: def(h).id,
                    rule_revision: def(h).revision,
                    tier: def(h).tier.as_str(),
                    rule_status: def(h).status.as_str(),
                })
                .collect(),
            evidence,
        };
        let verdict = if outcome.blocked {
            Verdict::Block(Block {
                request_id: request.request_id.to_string(),
                category_name: snap.category_name(&outcome.category),
                category: outcome.category,
                source: outcome.source,
            })
        } else {
            Verdict::Allow
        };
        // The response does not wait for the write.
        let store = store.clone();
        let runtime = Arc::clone(self);
        tokio::spawn(async move {
            let conn = store.conn.lock().await;
            if let Err(error) = store::record_event(&conn, &event) {
                Metrics::bump(&runtime.metrics.event_write_failures);
                tracing::warn!(%error, request_id = %event.request_id, "record request moderation event failed");
            }
        });
        verdict
    }

    /// Writes the in-memory rule counters.
    pub async fn flush(&self, store: &AppStore) {
        let pending: Vec<((i64, String), DailyCount)> = {
            let mut daily = self.daily.lock().unwrap_or_else(|e| e.into_inner());
            daily.drain().collect()
        };
        if pending.is_empty() {
            return;
        }
        let result = {
            let conn = store.conn.lock().await;
            store::flush_daily(&conn, &pending)
        };
        if let Err(error) = result {
            tracing::warn!(%error, "flush request moderation counters failed");
            let mut daily = self.daily.lock().unwrap_or_else(|e| e.into_inner());
            for (key, count) in pending {
                let entry = daily.entry(key).or_default();
                entry.hits += count.hits;
                entry.events += count.events;
                entry.blocks += count.blocks;
            }
        }
    }

    /// Reloads when another instance changed settings or rules (both bump
    /// the settings row), or when the UTC day rolled over.
    pub async fn reload_if_changed(&self, store: &AppStore) {
        let stored = {
            let conn = store.conn.lock().await;
            store::load_settings(&conn)
        };
        let current = self.snapshot();
        let changed = match stored {
            Ok(settings) => {
                settings.revision != current.settings.revision
                    || settings.ruleset_version != current.settings.ruleset_version
            }
            Err(error) => {
                tracing::warn!(%error, "read request moderation settings failed");
                return;
            }
        };
        if changed && let Err(error) = self.reload(store).await {
            tracing::warn!(%error, "reload request moderation failed");
        }
    }

    /// Counters not yet flushed, merged into `stored` (for rule statistics).
    pub fn pending_counts(&self) -> Vec<((i64, String), DailyCount)> {
        let daily = self.daily.lock().unwrap_or_else(|e| e.into_inner());
        daily.iter().map(|(k, v)| (k.clone(), *v)).collect()
    }
}

/// Flushes the rule counters and picks up changes made on other instances,
/// every 30 seconds.
pub async fn run_flusher(runtime: Arc<ModerationRuntime>, store: AppStore) -> anyhow::Result<()> {
    let mut interval = tokio::time::interval(FLUSH_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        interval.tick().await;
        runtime.flush(&store).await;
        runtime.reload_if_changed(&store).await;
    }
}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;
