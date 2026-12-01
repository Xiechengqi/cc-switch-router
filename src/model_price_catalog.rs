//! Loads the repository-owned price catalog into the database and serves an
//! in-process snapshot of it.
//!
//! `pricing/model-prices.json` is a repository-owned artefact DERIVED from
//! LiteLLM by `scripts/pricing/derive-model-prices.mjs` — not a vendored copy.
//! `SOURCE_PROVENANCE.json` policy (`runtimeAndBuildInputsMustBeRepositoryOwned`)
//! forbids vendoring a file that drives computation, so the derivation is
//! reviewed as a diff and committed as our own
//! (`docs/design-share-user-model-usage-and-pricing.md` §5.3).
//!
//! The build compresses the reviewed JSON verbatim. Loading verifies and
//! decompresses the embedded gzip stream before opening the write transaction.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io::Read;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::db::{Connection, OptionalExtension, TransactionBehavior, params};
use crate::error::AppError;
use crate::model_pricing::{ContextTier, MicrosPer1M, ModelPrice, RateSet, ServiceTier};

const EMBEDDED_CATALOG_GZIP: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/model-prices.json.gz"));

/// The derived generation covers all of history: re-deriving replaces it in
/// place so that correcting a price retroactively corrects every displayed
/// amount. Admin overrides use their own `effective_from` and are never touched
/// by the loader (§5.4 rule 3).
const DERIVED_EFFECTIVE_FROM: i64 = 0;

const SUPPORTED_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone)]
pub struct AdminModelPriceInput {
    pub price_key: String,
    pub display_name: String,
    pub input: i64,
    pub output: i64,
    pub cache_read: i64,
    pub cache_write_5m: i64,
    pub cache_write_1h: Option<i64>,
    pub expected_effective_from: Option<i64>,
    pub expect_unpriced: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminModelPriceResult {
    pub model_key: String,
    pub display_name: String,
    pub effective_from: i64,
    pub pricing_revision: String,
    pub execution_tariff: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminModelPriceRates {
    pub input: i64,
    pub output: i64,
    pub cache_read: i64,
    pub cache_write_5m: i64,
    pub cache_write_1h: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminModelPriceListItem {
    pub model_key: String,
    pub display_name: String,
    pub priced: bool,
    pub source: Option<String>,
    pub discovered_from: Vec<String>,
    pub effective_from: Option<i64>,
    pub rates_micros_per_1m: Option<AdminModelPriceRates>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminModelPriceList {
    pub pricing_revision: String,
    pub total: usize,
    pub priced: usize,
    pub unpriced: usize,
    pub admin_overrides: usize,
    pub models: Vec<AdminModelPriceListItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminModelPriceHistoryItem {
    pub effective_from: i64,
    pub effective_to: Option<i64>,
    pub display_name: String,
    pub source: String,
    pub current: bool,
    pub rates_micros_per_1m: AdminModelPriceRates,
}

// ---------------------------------------------------------------------------
// Embedded document
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CatalogDocument {
    schema_version: u32,
    revision: String,
    derived_at: String,
    source: CatalogSource,
    models: Vec<CatalogModel>,
    #[serde(default)]
    aliases: Vec<CatalogAlias>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CatalogSource {
    name: String,
    url: String,
    sha256: String,
    license: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CatalogModel {
    price_key: String,
    #[serde(default)]
    display_name: String,
    long_context_threshold: Option<u64>,
    #[serde(default)]
    long_context_inclusive: bool,
    #[serde(default)]
    supports_cache_breakdown: bool,
    #[serde(default)]
    source_note: String,
    rates: Vec<CatalogRate>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CatalogRate {
    service_tier: String,
    context_tier: String,
    /// Prices travel as decimal strings so no JSON parser ever rounds them.
    input: String,
    output: String,
    cache_read: String,
    cache_write5m: String,
    cache_write1h: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CatalogAlias {
    pattern: String,
    match_kind: String,
    price_key: String,
    #[serde(default)]
    priority: i64,
}

fn parse_micros(field: &str, raw: &str) -> Result<MicrosPer1M, AppError> {
    raw.trim().parse::<MicrosPer1M>().map_err(|error| {
        AppError::Internal(format!(
            "model price catalog: field `{field}` is not an integer micro-USD value ({raw}): {error}"
        ))
    })
}

fn embedded_document() -> Result<CatalogDocument, AppError> {
    let mut json = String::new();
    flate2::read::GzDecoder::new(EMBEDDED_CATALOG_GZIP)
        .read_to_string(&mut json)
        .map_err(|error| {
            AppError::Internal(format!("read compressed model price catalog: {error}"))
        })?;
    parse_document(&json)
}

fn parse_document(raw: &str) -> Result<CatalogDocument, AppError> {
    let document: CatalogDocument = serde_json::from_str(raw).map_err(|error| {
        AppError::Internal(format!("model price catalog is not parseable: {error}"))
    })?;
    if document.schema_version != SUPPORTED_SCHEMA_VERSION {
        return Err(AppError::Internal(format!(
            "model price catalog schema version {} is unsupported (expected {SUPPORTED_SCHEMA_VERSION})",
            document.schema_version
        )));
    }
    if document.models.is_empty() {
        return Err(AppError::Internal(
            "model price catalog contains no models".into(),
        ));
    }
    Ok(document)
}

// ---------------------------------------------------------------------------
// In-process snapshot
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct Generation {
    effective_from: i64,
    effective_to: Option<i64>,
    price: ModelPrice,
}

#[derive(Debug, Default)]
pub struct PricingCatalog {
    /// Full lowercase SHA-256 hex of the canonicalised effective price set.
    revision: String,
    /// price_key -> generations, ascending by `effective_from`.
    models: BTreeMap<String, Vec<Generation>>,
    exact_aliases: HashMap<String, String>,
    /// `(pattern, price_key)` pre-sorted by priority desc then pattern length
    /// desc, so the first prefix match wins (§6.2 rule 3 — otherwise `claude-`
    /// would steal every `claude-sonnet-4-5` request).
    prefix_aliases: Vec<(String, String)>,
}

impl PricingCatalog {
    /// A catalog of always-effective prices, for tests that need no database.
    #[cfg(test)]
    pub(crate) fn for_tests(prices: Vec<ModelPrice>) -> Self {
        Self {
            revision: "test".into(),
            models: prices
                .into_iter()
                .map(|price| {
                    (
                        price.price_key.clone(),
                        vec![Generation {
                            effective_from: 0,
                            effective_to: None,
                            price,
                        }],
                    )
                })
                .collect(),
            ..Default::default()
        }
    }

    pub fn revision(&self) -> &str {
        &self.revision
    }

    pub fn is_empty(&self) -> bool {
        self.models.is_empty()
    }

    pub fn model_count(&self) -> usize {
        self.models.len()
    }

    /// Maps observed model text to a catalog key (§6.2).
    ///
    /// Deliberately NOT a fuzzy family guess in the style of new-api's
    /// `strings.Contains` matching: a wrong price is worse than no price.
    ///
    /// Share logs store the Server wire name (`actual_model`, then `model`),
    /// which is often the catalog identity wrapped in a provider qualifier
    /// (`anthropic.`, `publishers/anthropic/models/`) or a runtime suffix
    /// (`-thinking`, `[1m]`, Bedrock `-v1:0`). Those wrappers are peeled
    /// into exact-match candidates; a candidate only wins if it is itself a
    /// catalog key or exact alias. `gpt-5-mini` therefore cannot collapse
    /// onto `gpt-5`.
    pub fn resolve_price_key(&self, model_text: &str) -> Option<&str> {
        let candidates = identity_candidates(model_text);
        if candidates.is_empty() {
            return None;
        }
        for candidate in &candidates {
            if let Some(resolved) = self.resolve_exact(candidate) {
                return Some(resolved);
            }
        }
        for candidate in &candidates {
            if let Some(resolved) = self.resolve_prefix(candidate) {
                return Some(resolved);
            }
        }
        None
    }

    fn resolve_exact(&self, needle: &str) -> Option<&str> {
        if let Some(key) = self.exact_aliases.get(needle) {
            return self.models.get_key_value(key).map(|(key, _)| key.as_str());
        }
        self.models
            .get_key_value(needle)
            .map(|(key, _)| key.as_str())
    }

    fn resolve_prefix(&self, needle: &str) -> Option<&str> {
        self.prefix_aliases
            .iter()
            .find(|(pattern, key)| {
                needle.starts_with(pattern.as_str()) && self.models.contains_key(key)
            })
            .and_then(|(_, key)| self.models.get_key_value(key).map(|(key, _)| key.as_str()))
    }

    /// The price generation in force at `at_unix` (§8.3: prices are read at the
    /// window end, so history keeps the price that was actually effective).
    pub fn price_at(&self, price_key: &str, at_unix: i64) -> Option<&ModelPrice> {
        self.models
            .get(price_key)?
            .iter()
            .rev()
            .find(|generation| {
                generation.effective_from <= at_unix
                    && generation.effective_to.is_none_or(|until| until > at_unix)
            })
            .map(|generation| &generation.price)
    }

    /// Convenience for the two-step "resolve identity, then price" path.
    pub fn lookup(&self, model_text: &str, at_unix: i64) -> Option<(&str, &ModelPrice)> {
        let key = self.resolve_price_key(model_text)?;
        let price = self.price_at(key, at_unix)?;
        Some((key, price))
    }

    /// Every model effective at `at_unix`, for the public price card (§9.2).
    pub fn effective_models(&self, at_unix: i64) -> Vec<(&str, &ModelPrice)> {
        self.models
            .keys()
            .filter_map(|key| {
                self.price_at(key, at_unix)
                    .map(|price| (key.as_str(), price))
            })
            .collect()
    }
}

impl PricingCatalog {
    /// The USD-equivalent quota tariff is this catalog, frozen at `at_unix`:
    /// what a Share user sees as a cost is what the Server deducts. Every
    /// tier and context row is materialized through the same fallback chain
    /// the display uses ([`crate::model_pricing::resolve_rates`]), cache
    /// writes without a 1h price are charged at the 5m rate like the display,
    /// and the long-context verdict counts all input including cache.
    pub fn execution_snapshot(
        &self,
        at_unix: i64,
    ) -> Result<crate::share_value_pricing::PricingSnapshot, crate::share_value_pricing::ValueError>
    {
        use crate::share_value_pricing::{
            CacheWritePolicy, ContextInputBasis, ExecutionModelPrice, ExecutionRates,
            PricingSnapshot, TARIFF_POLICY,
        };
        let rate = |value: MicrosPer1M| Some(value.max(0).to_string());
        let mut models = BTreeMap::new();
        for (key, price) in self.effective_models(at_unix) {
            let contexts: &[ContextTier] = if price.long_context_threshold.is_some() {
                &[ContextTier::Base, ContextTier::Long]
            } else {
                &[ContextTier::Base]
            };
            let mut rates = BTreeMap::new();
            for tier in ServiceTier::ALL {
                for &context in contexts {
                    let Some((set, _)) = crate::model_pricing::resolve_rates(price, tier, context)
                    else {
                        continue;
                    };
                    let write_5m = rate(set.cache_write_5m_micros_per_1m);
                    rates.insert(
                        format!("{}/{}", tier.as_str(), context.as_str()),
                        ExecutionRates {
                            input: rate(set.input_micros_per_1m),
                            output: rate(set.output_micros_per_1m),
                            cache_read: rate(set.cache_read_micros_per_1m),
                            cache_write1h: set
                                .cache_write_1h_micros_per_1m
                                .map_or_else(|| write_5m.clone(), rate),
                            cache_write5m: write_5m,
                            cache_write_policy: CacheWritePolicy::Both,
                        },
                    );
                }
            }
            let complete = ServiceTier::LEGACY.iter().all(|tier| {
                contexts.iter().all(|context| {
                    rates.contains_key(&format!("{}/{}", tier.as_str(), context.as_str()))
                })
            });
            // A model without a standard base row cannot be priced at all.
            if !complete {
                continue;
            }
            let model = ExecutionModelPrice {
                resources: Default::default(),
                context_input_basis: ContextInputBasis::RawInput,
                long_context_threshold: price.long_context_threshold,
                long_context_inclusive: price.long_context_inclusive,
                rates,
            };
            // One malformed catalog row must not take every other model's
            // USD quota down with it.
            if !crate::share_value_pricing::valid_model_key(key) || model.validate().is_err() {
                tracing::warn!(model = %key, "model price cannot be used for USD quotas; skipped");
                continue;
            }
            models.insert(key.to_string(), model);
        }
        let exact_aliases = self
            .exact_aliases
            .iter()
            .filter(|(alias, key)| {
                models.contains_key(*key)
                    && !models.contains_key(*alias)
                    && crate::share_value_pricing::valid_model_key(alias)
            })
            .map(|(alias, key)| (alias.clone(), key.clone()))
            .collect();
        Ok(PricingSnapshot {
            schema_version: 1,
            tariff_policy_id: TARIFF_POLICY.into(),
            currency: "USD".into(),
            models,
            exact_aliases,
        })
    }
}

// ---------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------

/// Parses the embedded catalog, replaces the `source='derived'` rows in one
/// `BEGIN IMMEDIATE`, then returns the in-process snapshot (§5.4).
///
/// The snapshot is held by the `Store` rather than in a process global so that
/// each connection owns the catalog that matches its own database — a global
/// would make one test's load visible to another's in-memory database.
///
/// Fail-closed: any error aborts startup, mirroring the baseline-checksum
/// stance in `src/schema.rs`. A silently half-loaded price catalog would show
/// plausible-looking numbers that are wrong.
pub fn load(conn: &Connection, now_unix: i64) -> Result<Arc<PricingCatalog>, AppError> {
    let document = embedded_document()?;
    write_derived_rows(conn, &document, now_unix)?;
    let catalog = Arc::new(read_snapshot(conn)?);
    tracing::info!(
        revision = %catalog.revision,
        models = catalog.models.len(),
        derived_revision = %document.revision,
        derived_at = %document.derived_at,
        source = %document.source.name,
        source_sha256 = %document.source.sha256,
        source_license = %document.source.license,
        source_url = %document.source.url,
        "loaded model price catalog"
    );
    Ok(catalog)
}

fn write_derived_rows(
    conn: &Connection,
    document: &CatalogDocument,
    now_unix: i64,
) -> Result<(), AppError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| AppError::Internal(format!("begin price catalog load failed: {error}")))?;

    // Wholesale replace of the derived generation. Idempotent, and the
    // `source` predicate is what keeps admin overrides alive across upgrades.
    // Rates cascade from the header delete.
    tx.execute(
        "DELETE FROM model_price_catalog WHERE source = 'derived'",
        params![],
    )
    .map_err(|error| AppError::Internal(format!("clear derived price catalog failed: {error}")))?;
    tx.execute(
        "DELETE FROM model_price_aliases WHERE source = 'derived'",
        params![],
    )
    .map_err(|error| AppError::Internal(format!("clear derived price aliases failed: {error}")))?;

    for model in &document.models {
        let price_key = model.price_key.trim().to_ascii_lowercase();
        if price_key.is_empty() {
            return Err(AppError::Internal(
                "model price catalog contains an empty priceKey".into(),
            ));
        }
        tx.execute(
            "INSERT INTO model_price_catalog (
                 price_key, effective_from, effective_to, display_name, currency,
                 long_context_threshold, long_context_inclusive, supports_cache_breakdown,
                 source, source_note, updated_at
             ) VALUES (?1, ?2, NULL, ?3, 'USD', ?4, ?5, ?6, 'derived', ?7, ?8)",
            params![
                price_key.as_str(),
                DERIVED_EFFECTIVE_FROM,
                model.display_name.as_str(),
                model.long_context_threshold.map(|value| value as i64),
                i64::from(model.long_context_inclusive),
                i64::from(model.supports_cache_breakdown),
                model.source_note.as_str(),
                now_unix,
            ],
        )
        .map_err(|error| {
            AppError::Internal(format!(
                "insert price catalog entry `{price_key}` failed: {error}"
            ))
        })?;

        if model.rates.is_empty() {
            return Err(AppError::Internal(format!(
                "model price catalog entry `{price_key}` carries no rates"
            )));
        }

        for rate in &model.rates {
            let input = parse_micros("input", &rate.input)?;
            let output = parse_micros("output", &rate.output)?;
            let cache_read = parse_micros("cacheRead", &rate.cache_read)?;
            let cache_write_5m = parse_micros("cacheWrite5m", &rate.cache_write5m)?;
            let cache_write_1h = rate
                .cache_write1h
                .as_deref()
                .map(|value| parse_micros("cacheWrite1h", value))
                .transpose()?;
            tx.execute(
                "INSERT INTO model_price_rates (
                     price_key, effective_from, service_tier, context_tier,
                     input_micros_per_1m, output_micros_per_1m, cache_read_micros_per_1m,
                     cache_write_5m_micros_per_1m, cache_write_1h_micros_per_1m
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    price_key.as_str(),
                    DERIVED_EFFECTIVE_FROM,
                    rate.service_tier.as_str(),
                    rate.context_tier.as_str(),
                    input,
                    output,
                    cache_read,
                    cache_write_5m,
                    cache_write_1h,
                ],
            )
            .map_err(|error| {
                AppError::Internal(format!(
                    "insert price rate `{price_key}/{}/{}` failed: {error}",
                    rate.service_tier, rate.context_tier
                ))
            })?;
        }
    }

    for alias in &document.aliases {
        tx.execute(
            "INSERT INTO model_price_aliases (pattern, match_kind, price_key, priority, source, updated_at)
             VALUES (?1, ?2, ?3, ?4, 'derived', ?5)",
            params![
                alias.pattern.trim().to_ascii_lowercase(),
                alias.match_kind.as_str(),
                alias.price_key.trim().to_ascii_lowercase(),
                alias.priority,
                now_unix,
            ],
        )
        .map_err(|error| {
            AppError::Internal(format!(
                "insert price alias `{}` failed: {error}",
                alias.pattern
            ))
        })?;
    }

    tx.commit()
        .map_err(|error| AppError::Internal(format!("commit price catalog load failed: {error}")))
}

pub fn upsert_admin_price(
    conn: &Connection,
    input: &AdminModelPriceInput,
    requested_at: i64,
) -> Result<i64, AppError> {
    if input.expected_effective_from.is_some() || input.expect_unpriced {
        let current: Option<i64> = conn
            .query_row(
                "SELECT effective_from FROM model_price_catalog
                 WHERE price_key = ?1 AND effective_from <= ?2
                   AND (effective_to IS NULL OR effective_to > ?2)
                 ORDER BY CASE source WHEN 'admin' THEN 0 ELSE 1 END, effective_from DESC
                 LIMIT 1",
                params![input.price_key, requested_at],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| {
                AppError::Internal(format!("read current model price failed: {error}"))
            })?;
        let matches_expectation = input
            .expected_effective_from
            .map_or(current.is_none(), |expected| current == Some(expected));
        if !matches_expectation {
            return Err(AppError::Conflict(
                "model price changed; reload the latest generation and retry".into(),
            ));
        }
    }
    let latest: Option<i64> = conn
        .query_row(
            "SELECT MAX(effective_from) FROM model_price_catalog WHERE price_key = ?1 AND source = 'admin'",
            params![input.price_key],
            |row| row.get(0),
        )
        .map_err(|error| AppError::Internal(format!("read admin model price generation failed: {error}")))?;
    let effective_from = latest.map_or(requested_at, |value| {
        requested_at.max(value.saturating_add(1))
    });
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| {
            AppError::Internal(format!("begin admin model price update failed: {error}"))
        })?;
    tx.execute(
        "UPDATE model_price_catalog SET effective_to = ?2, updated_at = ?2
         WHERE price_key = ?1 AND source = 'admin' AND effective_to IS NULL",
        params![input.price_key, effective_from],
    )
    .map_err(|error| {
        AppError::Internal(format!(
            "close admin model price generation failed: {error}"
        ))
    })?;
    tx.execute(
        "INSERT INTO model_price_catalog (
             price_key, effective_from, effective_to, display_name, currency,
             long_context_threshold, long_context_inclusive, supports_cache_breakdown,
             source, source_note, updated_at
         ) VALUES (?1, ?2, NULL, ?3, 'USD', NULL, 0, 1, 'admin', 'Router administrator override', ?2)",
        params![input.price_key, effective_from, input.display_name],
    )
    .map_err(|error| AppError::Internal(format!("insert admin model price failed: {error}")))?;
    tx.execute(
        "INSERT INTO model_price_rates (
             price_key, effective_from, service_tier, context_tier,
             input_micros_per_1m, output_micros_per_1m, cache_read_micros_per_1m,
             cache_write_5m_micros_per_1m, cache_write_1h_micros_per_1m
         ) VALUES (?1, ?2, 'standard', 'base', ?3, ?4, ?5, ?6, ?7)",
        params![
            input.price_key,
            effective_from,
            input.input,
            input.output,
            input.cache_read,
            input.cache_write_5m,
            input.cache_write_1h
        ],
    )
    .map_err(|error| {
        AppError::Internal(format!("insert admin model price rates failed: {error}"))
    })?;
    tx.commit().map_err(|error| {
        AppError::Internal(format!("commit admin model price update failed: {error}"))
    })?;
    Ok(effective_from)
}

pub fn close_admin_override(
    conn: &Connection,
    price_key: &str,
    expected_effective_from: i64,
    requested_at: i64,
) -> Result<i64, AppError> {
    let current: Option<i64> = conn
        .query_row(
            "SELECT effective_from FROM model_price_catalog
             WHERE price_key = ?1 AND source = 'admin' AND effective_to IS NULL
             ORDER BY effective_from DESC LIMIT 1",
            params![price_key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| {
            AppError::Internal(format!("read admin model price override failed: {error}"))
        })?;
    if current != Some(expected_effective_from) {
        return Err(AppError::Conflict(
            "model price override changed; reload and retry".into(),
        ));
    }
    let effective_to = requested_at.max(expected_effective_from.saturating_add(1));
    let changed = conn
        .execute(
            "UPDATE model_price_catalog SET effective_to = ?3, updated_at = ?3
             WHERE price_key = ?1 AND source = 'admin' AND effective_from = ?2 AND effective_to IS NULL",
            params![price_key, expected_effective_from, effective_to],
        )
        .map_err(|error| AppError::Internal(format!("close admin model price override failed: {error}")))?;
    if changed != 1 {
        return Err(AppError::Conflict(
            "model price override changed; reload and retry".into(),
        ));
    }
    Ok(effective_to)
}

pub fn list_admin_prices(
    conn: &Connection,
    catalog: &PricingCatalog,
    now_unix: i64,
) -> Result<AdminModelPriceList, AppError> {
    let mut discovered: BTreeMap<String, HashSet<String>> = BTreeMap::new();
    for (sql, source) in [
        (
            "SELECT DISTINCT price_key FROM model_price_catalog WHERE price_key != ''",
            "catalog",
        ),
        (
            "SELECT DISTINCT lower(trim(model_key)) FROM share_listing_usage_rollup",
            "usage",
        ),
        (
            "SELECT DISTINCT lower(COALESCE(NULLIF(trim(actual_model), ''), NULLIF(trim(requested_model), ''), '')) FROM share_model_health_state",
            "share",
        ),
    ] {
        let mut statement = conn.prepare(sql).map_err(|error| {
            AppError::Internal(format!("prepare model price discovery failed: {error}"))
        })?;
        let rows = statement
            .query_map(params![], |row| row.get::<_, String>(0))
            .map_err(|error| {
                AppError::Internal(format!("read model price discovery failed: {error}"))
            })?;
        for row in rows {
            let key = row.map_err(|error| {
                AppError::Internal(format!("read discovered model failed: {error}"))
            })?;
            if !key.is_empty() {
                discovered.entry(key).or_default().insert(source.into());
            }
        }
    }

    let mut models = Vec::with_capacity(discovered.len());
    for (observed_key, sources) in discovered {
        let resolved_key = catalog
            .resolve_price_key(&observed_key)
            .unwrap_or(&observed_key)
            .to_string();
        if models
            .iter()
            .any(|item: &AdminModelPriceListItem| item.model_key == resolved_key)
        {
            if let Some(item) = models
                .iter_mut()
                .find(|item| item.model_key == resolved_key)
            {
                for source in sources {
                    if !item.discovered_from.contains(&source) {
                        item.discovered_from.push(source);
                    }
                }
                item.discovered_from.sort();
            }
            continue;
        }
        let current = query_generation(conn, &resolved_key, now_unix)?;
        let mut discovered_from: Vec<_> = sources.into_iter().collect();
        if current.as_ref().is_some_and(|item| item.source == "admin") {
            discovered_from.push("admin".into());
        }
        discovered_from.sort();
        discovered_from.dedup();
        models.push(AdminModelPriceListItem {
            model_key: resolved_key.clone(),
            display_name: current
                .as_ref()
                .map(|item| item.display_name.clone())
                .unwrap_or_else(|| observed_key.clone()),
            priced: current.is_some(),
            source: current.as_ref().map(|item| item.source.clone()),
            discovered_from,
            effective_from: current.as_ref().map(|item| item.effective_from),
            rates_micros_per_1m: current.map(|item| item.rates_micros_per_1m),
        });
    }
    models.sort_by(|left, right| {
        left.priced
            .cmp(&right.priced)
            .then_with(|| {
                right
                    .source
                    .as_deref()
                    .eq(&Some("admin"))
                    .cmp(&left.source.as_deref().eq(&Some("admin")))
            })
            .then_with(|| left.model_key.cmp(&right.model_key))
    });
    let priced = models.iter().filter(|item| item.priced).count();
    let admin_overrides = models
        .iter()
        .filter(|item| item.source.as_deref() == Some("admin"))
        .count();
    Ok(AdminModelPriceList {
        pricing_revision: qualified_revision(catalog.revision()),
        total: models.len(),
        priced,
        unpriced: models.len().saturating_sub(priced),
        admin_overrides,
        models,
    })
}

fn query_generation(
    conn: &Connection,
    price_key: &str,
    at: i64,
) -> Result<Option<AdminModelPriceHistoryItem>, AppError> {
    conn.query_row(
        "SELECT c.effective_from, c.effective_to, c.display_name, c.source,
                r.input_micros_per_1m, r.output_micros_per_1m, r.cache_read_micros_per_1m,
                r.cache_write_5m_micros_per_1m, r.cache_write_1h_micros_per_1m
         FROM model_price_catalog c JOIN model_price_rates r
           ON r.price_key = c.price_key AND r.effective_from = c.effective_from
          AND r.service_tier = 'standard' AND r.context_tier = 'base'
         WHERE c.price_key = ?1 AND c.effective_from <= ?2
           AND (c.effective_to IS NULL OR c.effective_to > ?2)
         ORDER BY CASE c.source WHEN 'admin' THEN 0 ELSE 1 END, c.effective_from DESC LIMIT 1",
        params![price_key, at],
        |row| {
            Ok(AdminModelPriceHistoryItem {
                effective_from: row.get(0)?,
                effective_to: row.get(1)?,
                display_name: row.get(2)?,
                source: row.get(3)?,
                current: true,
                rates_micros_per_1m: AdminModelPriceRates {
                    input: row.get(4)?,
                    output: row.get(5)?,
                    cache_read: row.get(6)?,
                    cache_write_5m: row.get(7)?,
                    cache_write_1h: row.get(8)?,
                },
            })
        },
    )
    .optional()
    .map_err(|error| {
        AppError::Internal(format!(
            "read current model price generation failed: {error}"
        ))
    })
}

pub fn admin_price_history(
    conn: &Connection,
    price_key: &str,
    now_unix: i64,
) -> Result<Vec<AdminModelPriceHistoryItem>, AppError> {
    let mut statement = conn
        .prepare(
            "SELECT c.effective_from, c.effective_to, c.display_name, c.source,
                r.input_micros_per_1m, r.output_micros_per_1m, r.cache_read_micros_per_1m,
                r.cache_write_5m_micros_per_1m, r.cache_write_1h_micros_per_1m
         FROM model_price_catalog c JOIN model_price_rates r
           ON r.price_key = c.price_key AND r.effective_from = c.effective_from
          AND r.service_tier = 'standard' AND r.context_tier = 'base'
         WHERE c.price_key = ?1 ORDER BY c.effective_from DESC",
        )
        .map_err(|error| {
            AppError::Internal(format!("prepare model price history failed: {error}"))
        })?;
    let rows = statement
        .query_map(params![price_key], |row| {
            let effective_from: i64 = row.get(0)?;
            let effective_to: Option<i64> = row.get(1)?;
            Ok(AdminModelPriceHistoryItem {
                effective_from,
                effective_to,
                display_name: row.get(2)?,
                source: row.get(3)?,
                current: false,
                rates_micros_per_1m: AdminModelPriceRates {
                    input: row.get(4)?,
                    output: row.get(5)?,
                    cache_read: row.get(6)?,
                    cache_write_5m: row.get(7)?,
                    cache_write_1h: row.get(8)?,
                },
            })
        })
        .map_err(|error| AppError::Internal(format!("read model price history failed: {error}")))?;
    let mut history = rows.collect::<Result<Vec<_>, _>>().map_err(|error| {
        AppError::Internal(format!("decode model price history failed: {error}"))
    })?;
    if let Some(current) = query_generation(conn, price_key, now_unix)? {
        if let Some(item) = history.iter_mut().find(|item| {
            item.effective_from == current.effective_from && item.source == current.source
        }) {
            item.current = true;
        }
    }
    Ok(history)
}

/// Rebuilds the in-process snapshot from the database, so admin overrides
/// participate on exactly the same footing as derived rows.
fn read_snapshot(conn: &Connection) -> Result<PricingCatalog, AppError> {
    let mut headers = conn
        .prepare(
            "SELECT price_key, effective_from, effective_to, display_name,
                    long_context_threshold, long_context_inclusive, supports_cache_breakdown
             FROM model_price_catalog
             ORDER BY price_key ASC, effective_from ASC",
        )
        .map_err(|error| {
            AppError::Internal(format!("prepare price catalog read failed: {error}"))
        })?;
    let header_rows = headers
        .query_map(params![], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(|error| AppError::Internal(format!("read price catalog failed: {error}")))?;

    let mut models: BTreeMap<String, Vec<Generation>> = BTreeMap::new();
    for row in header_rows {
        let (
            price_key,
            effective_from,
            effective_to,
            display_name,
            threshold,
            inclusive,
            cache_breakdown,
        ) = row.map_err(|error| {
            AppError::Internal(format!("read price catalog row failed: {error}"))
        })?;
        models
            .entry(price_key.clone())
            .or_default()
            .push(Generation {
                effective_from,
                effective_to,
                price: ModelPrice {
                    price_key,
                    display_name,
                    long_context_threshold: threshold.and_then(|value| u64::try_from(value).ok()),
                    long_context_inclusive: inclusive != 0,
                    supports_cache_breakdown: cache_breakdown != 0,
                    rates: BTreeMap::new(),
                },
            });
    }

    let mut rates = conn
        .prepare(
            "SELECT price_key, effective_from, service_tier, context_tier,
                    input_micros_per_1m, output_micros_per_1m, cache_read_micros_per_1m,
                    cache_write_5m_micros_per_1m, cache_write_1h_micros_per_1m
             FROM model_price_rates
             ORDER BY price_key ASC, effective_from ASC, service_tier ASC, context_tier ASC",
        )
        .map_err(|error| AppError::Internal(format!("prepare price rate read failed: {error}")))?;
    let rate_rows = rates
        .query_map(params![], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, i64>(6)?,
                row.get::<_, i64>(7)?,
                row.get::<_, Option<i64>>(8)?,
            ))
        })
        .map_err(|error| AppError::Internal(format!("read price rates failed: {error}")))?;

    for row in rate_rows {
        let (price_key, effective_from, tier, ctx, input, output, cache_read, write_5m, write_1h) =
            row.map_err(|error| AppError::Internal(format!("read price rate row failed: {error}")))?;
        // The schema CHECKs already constrain these columns; an unrecognised
        // value here means the table was written outside the loader, so drop
        // the row rather than guess a tier.
        let (Some(tier), Some(ctx)) = (parse_service_tier(&tier), parse_context_tier(&ctx)) else {
            continue;
        };
        let Some(generations) = models.get_mut(&price_key) else {
            continue;
        };
        let Some(generation) = generations
            .iter_mut()
            .find(|generation| generation.effective_from == effective_from)
        else {
            continue;
        };
        generation.price.rates.insert(
            (tier, ctx),
            RateSet {
                input_micros_per_1m: input,
                output_micros_per_1m: output,
                cache_read_micros_per_1m: cache_read,
                cache_write_5m_micros_per_1m: write_5m,
                cache_write_1h_micros_per_1m: write_1h,
            },
        );
    }

    // A header with no rates can never produce an amount; keeping it would only
    // let `resolve_price_key` succeed and then `price_usage` return None, which
    // reads as "unpriced" anyway. Drop it so the counts stay honest.
    for generations in models.values_mut() {
        generations.retain(|generation| !generation.price.rates.is_empty());
    }
    models.retain(|_, generations| !generations.is_empty());

    let mut aliases = conn
        .prepare(
            "SELECT pattern, match_kind, price_key
             FROM model_price_aliases
             ORDER BY priority DESC, length(pattern) DESC, pattern ASC",
        )
        .map_err(|error| AppError::Internal(format!("prepare price alias read failed: {error}")))?;
    let alias_rows = aliases
        .query_map(params![], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|error| AppError::Internal(format!("read price aliases failed: {error}")))?;

    let mut exact_aliases = HashMap::new();
    let mut prefix_aliases = Vec::new();
    for row in alias_rows {
        let (pattern, kind, price_key) = row
            .map_err(|error| AppError::Internal(format!("read price alias row failed: {error}")))?;
        match kind.as_str() {
            // §6.2 rule 1: exact wins over prefix, so they live in separate
            // structures and are consulted in order.
            "exact" => {
                exact_aliases.entry(pattern).or_insert(price_key);
            }
            "prefix" => prefix_aliases.push((pattern, price_key)),
            _ => continue,
        }
    }

    let revision = compute_revision(&models, &exact_aliases, &prefix_aliases);
    Ok(PricingCatalog {
        revision,
        models,
        exact_aliases,
        prefix_aliases,
    })
}

fn parse_service_tier(raw: &str) -> Option<ServiceTier> {
    match raw {
        "standard" => Some(ServiceTier::Standard),
        "priority" => Some(ServiceTier::Priority),
        "flex" => Some(ServiceTier::Flex),
        "ultrafast" => Some(ServiceTier::Ultrafast),
        _ => None,
    }
}

fn parse_context_tier(raw: &str) -> Option<ContextTier> {
    match raw {
        "base" => Some(ContextTier::Base),
        "long" => Some(ContextTier::Long),
        _ => None,
    }
}

/// SHA-256 over a canonical rendering of the whole effective price set.
///
/// Any price, threshold or alias change moves the revision, which is what the
/// public endpoint's cache key and the owner response's `pricingRevision` are
/// built on. Field order is fixed here rather than inherited from a serializer
/// so the digest cannot drift with a serde attribute change.
fn compute_revision(
    models: &BTreeMap<String, Vec<Generation>>,
    exact_aliases: &HashMap<String, String>,
    prefix_aliases: &[(String, String)],
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"model-price-catalog\x1fv1\x1e");
    for (price_key, generations) in models {
        for generation in generations {
            hasher.update(price_key.as_bytes());
            hasher.update(b"\x1f");
            hasher.update(generation.effective_from.to_string().as_bytes());
            hasher.update(b"\x1f");
            hasher.update(
                generation
                    .effective_to
                    .map(|value| value.to_string())
                    .unwrap_or_default()
                    .as_bytes(),
            );
            hasher.update(b"\x1f");
            hasher.update(
                generation
                    .price
                    .long_context_threshold
                    .map(|value| value.to_string())
                    .unwrap_or_default()
                    .as_bytes(),
            );
            hasher.update(b"\x1f");
            hasher.update(if generation.price.long_context_inclusive {
                b"1"
            } else {
                b"0"
            });
            for ((tier, ctx), rates) in &generation.price.rates {
                hasher.update(b"\x1f");
                hasher.update(tier.as_str().as_bytes());
                hasher.update(b":");
                hasher.update(ctx.as_str().as_bytes());
                for value in [
                    rates.input_micros_per_1m,
                    rates.output_micros_per_1m,
                    rates.cache_read_micros_per_1m,
                    rates.cache_write_5m_micros_per_1m,
                    rates.cache_write_1h_micros_per_1m.unwrap_or(-1),
                ] {
                    hasher.update(b":");
                    hasher.update(value.to_string().as_bytes());
                }
            }
            hasher.update(b"\x1e");
        }
    }
    let mut exact: Vec<_> = exact_aliases.iter().collect();
    exact.sort();
    for (pattern, price_key) in exact {
        hasher.update(b"exact\x1f");
        hasher.update(pattern.as_bytes());
        hasher.update(b"\x1f");
        hasher.update(price_key.as_bytes());
        hasher.update(b"\x1e");
    }
    for (pattern, price_key) in prefix_aliases {
        hasher.update(b"prefix\x1f");
        hasher.update(pattern.as_bytes());
        hasher.update(b"\x1f");
        hasher.update(price_key.as_bytes());
        hasher.update(b"\x1e");
    }
    format!("{:x}", hasher.finalize())
}

/// Exact-match candidates derived from a logged model name.
///
/// Order is most-specific first: the original text, then successively
/// unwrapped identities. Every candidate is a whole-string identity, never a
/// family prefix, so `claude-sonnet-4-5-thinking` can land on
/// `claude-sonnet-4-5` while `gpt-5-mini` cannot land on `gpt-5`.
pub(crate) fn identity_candidates(model_text: &str) -> Vec<String> {
    let mut ordered = Vec::new();
    let mut seen = HashSet::new();
    let mut queue = VecDeque::new();
    queue.push_back(model_text.trim().to_ascii_lowercase());
    while let Some(current) = queue.pop_front() {
        if current.is_empty() || !seen.insert(current.clone()) {
            continue;
        }
        ordered.push(current.clone());
        for next in unwrap_identity(&current) {
            if !next.is_empty() && !seen.contains(&next) {
                queue.push_back(next);
            }
        }
    }
    ordered
}

fn unwrap_identity(value: &str) -> Vec<String> {
    let mut out = Vec::new();
    push_unique(&mut out, strip_path_leaf(value));
    push_unique(&mut out, strip_provider_dot_prefix(value));
    push_unique(&mut out, strip_runtime_suffix(value));
    push_unique(&mut out, strip_date_stamp(value));
    push_unique(&mut out, claude_dot_version_to_hyphen(value));
    out
}

fn push_unique(out: &mut Vec<String>, next: Option<String>) {
    if let Some(next) = next {
        if !out.iter().any(|existing| existing == &next) {
            out.push(next);
        }
    }
}

/// `publishers/anthropic/models/claude-sonnet-4-5` → `claude-sonnet-4-5`.
/// Also covers `moonshotai/kimi-k2.5` and OpenRouter-style `anthropic/...`.
fn strip_path_leaf(value: &str) -> Option<String> {
    let leaf = value.rsplit('/').next()?.trim();
    if leaf.is_empty() || leaf == value {
        return None;
    }
    Some(leaf.to_string())
}

/// `anthropic.claude-sonnet-4-5-20250514-v1:0` → `claude-sonnet-4-5-20250514-v1:0`
/// and `global.anthropic.claude-opus-4-8` → `claude-opus-4-8`.
///
/// Only a known vendor token before the first `claude-` / `gpt-` / `o[0-9]`
/// stem is peeled, so `gpt-5.5` is left alone.
fn strip_provider_dot_prefix(value: &str) -> Option<String> {
    const STEMS: &[&str] = &[
        "claude-",
        "gpt-",
        "gemini-",
        "kimi-",
        "glm-",
        "deepseek-",
        "codex-",
    ];
    let mut stem_at = None;
    for stem in STEMS {
        if let Some(at) = value.find(stem) {
            if at > 0 && value.as_bytes()[at - 1] == b'.' {
                stem_at = Some(stem_at.map_or(at, |current: usize| current.min(at)));
            }
        }
    }
    // OpenAI o-series keys (`o1`, `o3`, `o4-mini`) sit after a vendor
    // qualifier too, but the stem is a single letter+digit so it must be
    // bounded or `global.` would match the `o1` inside `anthropic`.
    for (i, _) in value.match_indices('o') {
        if i == 0 || value.as_bytes()[i - 1] != b'.' {
            continue;
        }
        let after = &value[i + 1..];
        if after.starts_with(|ch: char| ch.is_ascii_digit()) {
            stem_at = Some(stem_at.map_or(i, |current| current.min(i)));
        }
    }
    let stem_at = stem_at?;
    let prefix = &value[..stem_at - 1];
    if prefix.is_empty()
        || !prefix
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_alphanumeric()))
    {
        return None;
    }
    Some(value[stem_at..].to_string())
}

/// Runtime / vendor packaging that does not change the priced identity:
/// `-thinking`, `-latest`, `[1m]`, `-1m`, Bedrock `-v1:0` / `:0`.
/// Date stamps stay — they are themselves catalog keys.
fn strip_runtime_suffix(value: &str) -> Option<String> {
    let mut current = value.to_string();
    let mut changed = false;
    loop {
        let mut stripped = false;
        for suffix in ["-thinking", "-latest"] {
            if let Some(next) = current.strip_suffix(suffix) {
                if next.is_empty() {
                    break;
                }
                current = next.to_string();
                stripped = true;
                changed = true;
            }
        }
        for suffix in ["[1m]", "-1m"] {
            if let Some(next) = current.strip_suffix(suffix) {
                if next.is_empty() {
                    break;
                }
                current = next.to_string();
                stripped = true;
                changed = true;
            }
        }
        if let Some(next) = strip_bedrock_revision(&current) {
            current = next;
            stripped = true;
            changed = true;
        }
        if !stripped {
            break;
        }
    }
    changed.then_some(current)
}

/// `claude-sonnet-4-5-20250929-v1:0` → `claude-sonnet-4-5-20250929`.
/// The dated-v1:0 form is itself a catalog key, so the original is tried
/// first; this only fires when that exact key is absent.
fn strip_bedrock_revision(value: &str) -> Option<String> {
    if let Some(next) = value.strip_suffix(":0") {
        if let Some(base) = next.rsplit_once("-v") {
            if !base.0.is_empty() && base.1.bytes().all(|byte| byte.is_ascii_digit()) {
                return Some(base.0.to_string());
            }
        }
        if !next.is_empty() {
            return Some(next.to_string());
        }
    }
    None
}

/// `claude-sonnet-4-5-20250514` → `claude-sonnet-4-5`.
///
/// Date stamps that are themselves catalog keys are tried first (BFS
/// most-specific-first). This only fires when that dated key is absent, so
/// `claude-sonnet-4-5-20250929` still prefers its own catalog row.
fn strip_date_stamp(value: &str) -> Option<String> {
    let (base, suffix) = value.rsplit_once('-')?;
    if suffix.len() == 8 && suffix.bytes().all(|byte| byte.is_ascii_digit()) && !base.is_empty() {
        return Some(base.to_string());
    }
    None
}

/// Kiro writes `claude-sonnet-4.8`; the catalog key is `claude-sonnet-4-8`.
fn claude_dot_version_to_hyphen(value: &str) -> Option<String> {
    let rest = value.strip_prefix("claude-")?;
    let (family, version) = rest.split_once('-')?;
    if !matches!(family, "sonnet" | "opus" | "haiku") {
        return None;
    }
    if !version.contains('.')
        || !version
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte == b'.')
    {
        return None;
    }
    Some(format!("claude-{family}-{}", version.replace('.', "-")))
}

/// `sha256:<full hex>` for the owner surface (§9.1).
pub fn qualified_revision(revision: &str) -> String {
    if revision.is_empty() {
        return String::new();
    }
    format!("sha256:{revision}")
}

/// Short form for the public surface's cache key (§9.2).
pub fn short_revision(revision: &str) -> String {
    revision.chars().take(12).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model_pricing::{TokenSplit, price_usage};

    fn fixture_conn() -> Connection {
        let conn = crate::test_support::database().expect("copy test database");
        conn.pragma_update(None, "foreign_keys", "ON")
            .expect("enable foreign keys");
        conn
    }

    #[test]
    fn execution_snapshots_keep_legacy_models_and_only_publish_explicit_ultrafast() {
        let rates = RateSet {
            input_micros_per_1m: 1_000_000,
            output_micros_per_1m: 2_000_000,
            cache_read_micros_per_1m: 100_000,
            cache_write_5m_micros_per_1m: 0,
            cache_write_1h_micros_per_1m: None,
        };
        let legacy = ModelPrice {
            price_key: "legacy-test".into(),
            display_name: "Legacy".into(),
            long_context_threshold: None,
            long_context_inclusive: false,
            supports_cache_breakdown: false,
            rates: BTreeMap::from([((ServiceTier::Standard, ContextTier::Base), rates.clone())]),
        };
        let mut modern = legacy.clone();
        modern.price_key = "ultrafast-test".into();
        modern.rates.insert(
            (ServiceTier::Ultrafast, ContextTier::Base),
            RateSet {
                input_micros_per_1m: 9_000_000,
                ..rates
            },
        );
        let catalog = PricingCatalog::for_tests(vec![legacy, modern]);
        let snapshot = catalog.execution_snapshot(1).unwrap();
        let legacy = snapshot.model("legacy-test").unwrap();
        assert_eq!(legacy.rates.len(), 3);
        assert!(!legacy.supports_tier("ultrafast"));
        let modern = snapshot.model("ultrafast-test").unwrap();
        assert_eq!(
            modern.rates["ultrafast/base"].input.as_deref(),
            Some("9000000")
        );
        snapshot.revision().unwrap();
    }

    #[test]
    fn embedded_document_parses() {
        let document = embedded_document().expect("parse embedded catalog");
        assert_eq!(document.schema_version, SUPPORTED_SCHEMA_VERSION);
        assert!(document.models.len() > 100, "{}", document.models.len());
        assert_eq!(document.source.license, "MIT");
        for model in &document.models {
            assert_eq!(model.price_key, model.price_key.to_ascii_lowercase());
            assert!(!model.rates.is_empty(), "{} has no rates", model.price_key);
            // Every model must carry the standard/base row: it is the last rung
            // of the §5.2 fallback chain, so its absence would make some tier
            // combinations unpriceable.
            assert!(
                model
                    .rates
                    .iter()
                    .any(|rate| rate.service_tier == "standard" && rate.context_tier == "base"),
                "{} lacks standard/base",
                model.price_key
            );
        }
    }

    #[test]
    fn load_is_idempotent_and_matches_the_document() {
        let conn = fixture_conn();
        let document = embedded_document().expect("parse");
        let first = load(&conn, 1_757_462_400).expect("first load");
        let second = load(&conn, 1_757_462_500).expect("second load");
        assert_eq!(first.revision(), second.revision());
        assert_eq!(first.model_count(), document.models.len());

        let headers: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM model_price_catalog WHERE source = 'derived'",
                params![],
                |row| row.get(0),
            )
            .expect("count headers");
        assert_eq!(headers as usize, document.models.len());
        let rates: i64 = conn
            .query_row("SELECT COUNT(*) FROM model_price_rates", params![], |row| {
                row.get(0)
            })
            .expect("count rates");
        let expected_rates: usize = document.models.iter().map(|model| model.rates.len()).sum();
        assert_eq!(rates as usize, expected_rates);
    }

    #[test]
    fn load_never_touches_admin_rows() {
        let conn = fixture_conn();
        load(&conn, 1_757_462_400).expect("initial load");
        conn.execute(
            "INSERT INTO model_price_catalog (
                 price_key, effective_from, display_name, source, updated_at
             ) VALUES ('house-model', 100, 'House Model', 'admin', 100)",
            params![],
        )
        .expect("insert admin header");
        conn.execute(
            "INSERT INTO model_price_rates (
                 price_key, effective_from, service_tier, context_tier,
                 input_micros_per_1m, output_micros_per_1m,
                 cache_read_micros_per_1m, cache_write_5m_micros_per_1m
             ) VALUES ('house-model', 100, 'standard', 'base', 1000000, 2000000, 100000, 1250000)",
            params![],
        )
        .expect("insert admin rate");

        let reloaded = load(&conn, 1_757_462_500).expect("reload");
        let survived: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM model_price_catalog WHERE source = 'admin'",
                params![],
                |row| row.get(0),
            )
            .expect("count admin rows");
        assert_eq!(survived, 1);
        assert!(reloaded.price_at("house-model", 1_757_462_500).is_some());
        // Before its effective_from the admin entry does not exist yet.
        assert!(reloaded.price_at("house-model", 99).is_none());
    }

    #[test]
    fn revision_moves_when_a_price_moves() {
        let conn = fixture_conn();
        let before = load(&conn, 1_757_462_400)
            .expect("load")
            .revision()
            .to_string();
        conn.execute(
            "UPDATE model_price_rates SET output_micros_per_1m = output_micros_per_1m + 1
             WHERE price_key = (SELECT MIN(price_key) FROM model_price_rates)",
            params![],
        )
        .expect("bump a price");
        let after = read_snapshot(&conn).expect("re-read").revision;
        assert_ne!(before, after);
        assert_eq!(before.len(), 64);
        assert_eq!(short_revision(&before).len(), 12);
        assert_eq!(qualified_revision(&before), format!("sha256:{before}"));
    }

    #[test]
    fn resolves_a_known_model_and_prices_it() {
        let conn = fixture_conn();
        let catalog = load(&conn, 1_757_462_400).expect("load");
        let (key, price) = catalog
            .lookup("  Claude-3-7-Sonnet-20250219 ", 1_757_462_400)
            .expect("resolve claude 3.7 sonnet");
        assert_eq!(key, "claude-3-7-sonnet-20250219");
        let priced = price_usage(
            price,
            ServiceTier::Standard,
            &TokenSplit {
                input: 1_000_000,
                ..TokenSplit::default()
            },
            0,
        )
        .expect("price");
        assert_eq!(priced.total_micros, 3_000_000);
    }

    #[test]
    fn execution_snapshot_is_the_displayed_price() {
        use crate::share_value_pricing::{MAX_SNAPSHOT_BYTES, PICOS_PER_MICRO, ValueTokens};
        let conn = fixture_conn();
        let at = 1_757_462_400;
        let catalog = load(&conn, at).expect("load");
        let snapshot = catalog.execution_snapshot(at).expect("derive");
        let json = snapshot.canonical_json().expect("valid tariff");
        assert!(json.len() < MAX_SNAPSHOT_BYTES, "{} bytes", json.len());
        assert_eq!(snapshot.models.len(), catalog.effective_models(at).len());
        // Deterministic: the same catalog always publishes the same revision.
        assert_eq!(
            snapshot.revision().unwrap(),
            catalog.execution_snapshot(at).unwrap().revision().unwrap()
        );

        let key = "claude-3-7-sonnet-20250219";
        let display = catalog.price_at(key, at).expect("display price");
        let execution = snapshot.model(key).expect("execution price");
        let split = TokenSplit {
            input: 120_000,
            output: 30_000,
            cache_read: 50_000,
            cache_write: 10_000,
        };
        for tier in ServiceTier::LEGACY {
            let shown = price_usage(
                display,
                tier,
                &split,
                split.input + split.cache_read + split.cache_write,
            )
            .expect("display prices every tier through its fallback chain");
            let charged = execution
                .price(
                    tier.as_str(),
                    &ValueTokens {
                        fresh_input: split.input,
                        output: split.output,
                        cache_read: split.cache_read,
                        cache_write5m: split.cache_write,
                        ..ValueTokens::default()
                    },
                )
                .expect("execution prices every tier");
            // Display truncates each line to whole micros; execution keeps picos.
            let charged_micros = charged.usage_picos / PICOS_PER_MICRO;
            assert!(
                (charged_micros - shown.total_micros).abs() <= 4,
                "{tier:?}: charged {charged_micros} vs shown {}",
                shown.total_micros
            );
        }
    }

    #[test]
    fn admin_priced_models_join_the_execution_snapshot() {
        let conn = fixture_conn();
        load(&conn, 1_757_462_400).expect("initial load");
        conn.execute(
            "INSERT INTO model_price_catalog (
                 price_key, effective_from, display_name, source, updated_at
             ) VALUES ('house-model', 100, 'House Model', 'admin', 100)",
            params![],
        )
        .expect("insert admin header");
        conn.execute(
            "INSERT INTO model_price_rates (
                 price_key, effective_from, service_tier, context_tier,
                 input_micros_per_1m, output_micros_per_1m,
                 cache_read_micros_per_1m, cache_write_5m_micros_per_1m
             ) VALUES ('house-model', 100, 'standard', 'base', 1000000, 2000000, 100000, 1250000)",
            params![],
        )
        .expect("insert admin rate");
        let catalog = load(&conn, 1_757_462_500).expect("reload");
        let snapshot = catalog.execution_snapshot(1_757_462_500).expect("derive");
        let model = snapshot
            .model("House-Model")
            .expect("admin price is executable");
        // Priority and flex fall back to standard, as the display does.
        for key in ["standard/base", "priority/base", "flex/base"] {
            let rates = &model.rates[key];
            assert_eq!(rates.input.as_deref(), Some("1000000"));
            // No 1h price: every cache write costs the 5m rate, as displayed.
            assert_eq!(rates.cache_write1h.as_deref(), Some("1250000"));
        }
        assert!(snapshot.model("unpriced-model").is_err());
    }

    #[test]
    fn execution_lookup_unwraps_wire_names_like_the_display() {
        let conn = fixture_conn();
        let at = 1_757_462_400;
        let catalog = load(&conn, at).expect("load");
        let snapshot = catalog.execution_snapshot(at).expect("derive");
        for observed in [
            "claude-3-7-sonnet-20250219",
            "  Claude-3-7-Sonnet-20250219 ",
            "anthropic.claude-3-7-sonnet-20250219-v1:0",
            "claude-3-7-sonnet-20250219-thinking",
            "publishers/anthropic/models/claude-3-7-sonnet-20250219",
            "gpt-5-unknown-variant",
            "totally-made-up-model",
        ] {
            let shown = catalog.lookup(observed, at).map(|(key, _)| key.to_string());
            let charged = snapshot.model(observed).ok().map(|price| {
                snapshot
                    .models
                    .iter()
                    .find(|(_, candidate)| std::ptr::eq(*candidate, price))
                    .map(|(key, _)| key.clone())
                    .unwrap()
            });
            assert_eq!(charged, shown, "{observed}");
        }
    }

    #[test]
    fn unknown_model_resolves_to_nothing_rather_than_a_guess() {
        let conn = fixture_conn();
        let catalog = load(&conn, 1_757_462_400).expect("load");
        assert!(catalog.resolve_price_key("totally-made-up-model").is_none());
        assert!(catalog.resolve_price_key("").is_none());
        assert!(catalog.resolve_price_key("   ").is_none());
        // A more-specific sibling must not collapse onto a shorter catalog
        // key: that would be the family guess §6.2 forbids.
        assert!(catalog.resolve_price_key("gpt-5-unknown-variant").is_none());
        assert!(
            catalog
                .resolve_price_key("claude-sonnet-4-5-unknown")
                .is_none()
        );
    }

    #[test]
    fn unwraps_server_wire_names_onto_catalog_keys() {
        let conn = fixture_conn();
        let catalog = load(&conn, 1_757_462_400).expect("load");
        let assert_exact_or_unwrapped = |observed: &str, unwrapped: &str| {
            let expected = catalog
                .exact_aliases
                .get(observed)
                .map(String::as_str)
                .filter(|key| catalog.models.contains_key(*key))
                .or_else(|| {
                    catalog
                        .models
                        .get_key_value(observed)
                        .map(|(key, _)| key.as_str())
                })
                .unwrap_or(unwrapped);
            assert_eq!(catalog.resolve_price_key(observed), Some(expected));
        };
        // Runtime wrappers around a catalog identity.
        assert_exact_or_unwrapped("claude-sonnet-4-5-thinking", "claude-sonnet-4-5");
        assert_exact_or_unwrapped("claude-sonnet-4-5[1m]", "claude-sonnet-4-5");
        assert_exact_or_unwrapped("claude-sonnet-4-5-thinking[1m]", "claude-sonnet-4-5");
        // Provider-qualified wire names from Bedrock / Antigravity / Kiro.
        // A source-owned exact key or alias remains more specific than its
        // unwrapped identity; otherwise the whole-string unwrapped key is used.
        assert_exact_or_unwrapped(
            "anthropic.claude-sonnet-4-5-20250929-v1:0",
            "claude-sonnet-4-5-20250929-v1:0",
        );
        assert_exact_or_unwrapped(
            "anthropic.claude-sonnet-4-5-20250514-v1:0",
            "claude-sonnet-4-5",
        );
        assert_exact_or_unwrapped(
            "publishers/anthropic/models/claude-sonnet-4-5",
            "claude-sonnet-4-5",
        );
        assert_exact_or_unwrapped("global.anthropic.claude-opus-4-8", "claude-opus-4-8");
        assert_exact_or_unwrapped("claude-opus-4.8", "claude-opus-4-8");
        assert_exact_or_unwrapped("claude-sonnet-4-6[1m][1M]", "claude-sonnet-4-6");
        // Dated catalog keys stay themselves; undated dates fall back.
        assert_eq!(
            catalog.resolve_price_key("claude-sonnet-4-5-20250929"),
            Some("claude-sonnet-4-5-20250929")
        );
        // A more-specific catalog key must win over its shorter sibling.
        assert_eq!(catalog.resolve_price_key("gpt-5-mini"), Some("gpt-5-mini"));
        assert_exact_or_unwrapped("claude-opus-4-6-thinking", "claude-opus-4-6");
        // Bare catalog keys still resolve exactly.
        assert_eq!(
            catalog.resolve_price_key("  Claude-Sonnet-4-5 "),
            Some("claude-sonnet-4-5")
        );
    }

    #[test]
    fn prefix_aliases_prefer_the_longest_pattern() {
        let conn = fixture_conn();
        load(&conn, 1_757_462_400).expect("load");
        conn.execute(
            "INSERT INTO model_price_aliases (pattern, match_kind, price_key, priority, source, updated_at)
             VALUES ('claude-', 'prefix', 'claude-3-7-sonnet-20250219', 0, 'admin', 1)",
            params![],
        )
        .expect("insert broad alias");
        conn.execute(
            "INSERT INTO model_price_aliases (pattern, match_kind, price_key, priority, source, updated_at)
             VALUES ('claude-3-7-sonnet-thinking', 'prefix', 'claude-3-7-sonnet-20250219', 0, 'admin', 1)",
            params![],
        )
        .expect("insert specific alias");
        let catalog = read_snapshot(&conn).expect("re-read");
        assert_eq!(
            catalog.resolve_price_key("claude-3-7-sonnet-thinking-2025"),
            Some("claude-3-7-sonnet-20250219")
        );
        assert_eq!(
            catalog
                .prefix_aliases
                .first()
                .map(|(pattern, _)| pattern.as_str()),
            Some("claude-3-7-sonnet-thinking")
        );
    }

    #[test]
    fn exact_alias_beats_prefix_alias() {
        let conn = fixture_conn();
        load(&conn, 1_757_462_400).expect("load");
        conn.execute(
            "INSERT INTO model_price_aliases (pattern, match_kind, price_key, priority, source, updated_at)
             VALUES ('gpt-5-codex-mini', 'prefix', 'claude-3-7-sonnet-20250219', 9, 'admin', 1)",
            params![],
        )
        .expect("insert prefix alias");
        conn.execute(
            "INSERT INTO model_price_aliases (pattern, match_kind, price_key, priority, source, updated_at)
             VALUES ('gpt-5-codex-mini', 'exact', 'claude-3-7-sonnet-20250219', 0, 'admin', 1)",
            params![],
        )
        .expect("insert exact alias");
        let catalog = read_snapshot(&conn).expect("re-read");
        assert!(catalog.exact_aliases.contains_key("gpt-5-codex-mini"));
    }

    #[test]
    fn rejects_a_document_with_a_bad_schema_version() {
        let raw = r#"{"schemaVersion":99,"revision":"x","derivedAt":"2026-01-01",
            "source":{"name":"n","url":"u","sha256":"s","license":"MIT"},
            "models":[],"aliases":[]}"#;
        assert!(parse_document(raw).is_err());
    }

    #[test]
    fn rejects_an_empty_document() {
        let raw = r#"{"schemaVersion":1,"revision":"x","derivedAt":"2026-01-01",
            "source":{"name":"n","url":"u","sha256":"s","license":"MIT"},
            "models":[],"aliases":[]}"#;
        assert!(parse_document(raw).is_err());
    }

    #[test]
    fn admin_price_updates_are_generation_safe_and_survive_derived_reload() {
        let conn = fixture_conn();
        load(&conn, 100).expect("load derived catalog");
        let input = AdminModelPriceInput {
            price_key: "claude-opus-5".into(),
            display_name: "Claude Opus 5".into(),
            input: 15_000_000,
            output: 75_000_000,
            cache_read: 1_500_000,
            cache_write_5m: 18_750_000,
            cache_write_1h: Some(30_000_000),
            expected_effective_from: None,
            expect_unpriced: false,
        };
        assert_eq!(upsert_admin_price(&conn, &input, 200).unwrap(), 200);
        assert_eq!(upsert_admin_price(&conn, &input, 200).unwrap(), 201);
        let catalog = load(&conn, 300).expect("reload with derived rows");
        let (_, price) = catalog.lookup("claude-opus-5", 300).expect("admin price");
        assert_eq!(
            price.rates[&(ServiceTier::Standard, ContextTier::Base)].output_micros_per_1m,
            75_000_000
        );
        let generations: i64 = conn.query_row(
            "SELECT COUNT(*) FROM model_price_catalog WHERE price_key = 'claude-opus-5' AND source = 'admin'",
            params![], |row| row.get(0),
        ).unwrap();
        assert_eq!(generations, 2);
        let list = list_admin_prices(&conn, &catalog, 300).expect("list admin prices");
        let item = list
            .models
            .iter()
            .find(|item| item.model_key == "claude-opus-5")
            .unwrap();
        assert_eq!(item.source.as_deref(), Some("admin"));
        assert_eq!(item.effective_from, Some(201));
        assert_eq!(list.admin_overrides, 1);

        let mut stale = input.clone();
        stale.expected_effective_from = Some(200);
        assert!(matches!(
            upsert_admin_price(&conn, &stale, 301),
            Err(AppError::Conflict(_))
        ));
        stale.expected_effective_from = None;
        stale.expect_unpriced = true;
        assert!(matches!(
            upsert_admin_price(&conn, &stale, 301),
            Err(AppError::Conflict(_))
        ));

        assert_eq!(
            close_admin_override(&conn, "claude-opus-5", 201, 301).unwrap(),
            301
        );
        let history = admin_price_history(&conn, "claude-opus-5", 301).unwrap();
        assert_eq!(
            history.iter().filter(|item| item.source == "admin").count(),
            2
        );
        assert!(
            !history
                .iter()
                .any(|item| item.current && item.source == "admin")
        );
    }
}
