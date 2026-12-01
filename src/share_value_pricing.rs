//! Share API-price-equivalent quotas. Repository-owned v1 wire and arithmetic.
//! This module has no IO, wallet, market accounting, or external price lookup.
//! Router and Server implement the same specification and golden vectors.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

#[allow(dead_code)] // Mirrored execution domain; settlement runs on Server.
mod resources;
pub use resources::*;

pub const TARIFF_POLICY: &str = "api-equivalent-v1";
pub const PICOS_PER_MICRO: i128 = 1_000_000;
pub const PICOS_PER_USD: i128 = 1_000_000_000_000;
pub const MAX_LIMIT_MICROS: i128 = 1_000_000_000_000_000;
pub const MAX_SNAPSHOT_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_MODELS: usize = 10_000;
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ValueUsageEdit {
    pub action: ValueUsageEditAction,
    pub target_picos: Option<String>,
    pub expected_grant_revision: u64,
    pub window_id: String,
    pub expected_watermark: u64,
    pub operation_id: String,
    pub reason: String,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ValueUsageEditAction {
    Set,
    Clear,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ValueMeteringBinding {
    pub quota_policy_epoch: String,
    pub value_metered_from_ms: i64,
    pub effective_from_ms: i64,
    pub pricing_revision: String,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ValueQuotaStatus {
    pub email: String,
    pub policy_epoch: String,
    pub window_id: String,
    pub window_starts_at_ms: i64,
    pub resets_at_ms: Option<i64>,
    pub metered_from_ms: i64,
    pub active_pricing_revision: String,
    pub usage_pricing_revisions_digest: String,
    pub usage_watermark: u64,
    pub limit_usd_micros: Option<String>,
    pub used_picos: String,
    pub observed_picos: String,
    pub manual_offset_picos: String,
    pub pending_risk_picos: String,
    pub metering_status: String,
    pub synced_at_ms: i64,
    /// Attempts in this window metered at $0 for a price-type reason. Sent
    /// only to Routers advertising `valueQuotaUnpricedV1`; absent fields keep
    /// older projections byte-identical.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unpriced_requests: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unpriced_tokens: Option<u64>,
    /// Distinct effective model names, at most 20, sorted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unpriced_models: Option<Vec<String>>,
}
/// Upper bound on `unpricedModels` a Server may report.
pub const MAX_UNPRICED_MODELS: usize = 20;
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PricingManifest {
    pub installation_id: String,
    pub revision: String,
    pub effective_from_ms: i64,
    pub snapshot: PricingSnapshot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ValueError {
    InvalidDecimal,
    OutOfRange,
    InvalidPolicy,
    InvalidSnapshot,
    PriceUnavailable,
    UsageUnavailable,
    Overflow,
}
impl std::fmt::Display for ValueError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::InvalidDecimal => "invalid canonical unsigned decimal",
            Self::OutOfRange => "value exceeds the supported range",
            Self::InvalidPolicy => "invalid USD-equivalent quota policy",
            Self::InvalidSnapshot => "invalid pricing snapshot",
            Self::PriceUnavailable => "price_unavailable",
            Self::UsageUnavailable => "usage_unavailable",
            Self::Overflow => "quota arithmetic overflow",
        })
    }
}
impl std::error::Error for ValueError {}

pub fn unsigned_decimal(raw: &str) -> Result<i128, ValueError> {
    if raw.is_empty()
        || raw.len() > 39
        || (raw.len() > 1 && raw.starts_with('0'))
        || !raw.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(ValueError::InvalidDecimal);
    }
    raw.parse().map_err(|_| ValueError::OutOfRange)
}

/// What an owner-managed USD grant does with usage the tariff cannot price.
/// Market seats always refuse it, whatever this says.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UnpricedUsage {
    /// Serve and meter at `$0` under an explicit reason (the default).
    #[default]
    Zero,
    /// Refuse before any upstream I/O.
    Reject,
}
impl UnpricedUsage {
    pub fn is_zero(&self) -> bool {
        *self == Self::Zero
    }
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ValueQuota {
    pub limit_usd_micros: String,
    pub tariff_policy_id: String,
    /// Omitted (`zero`) keeps every pre-existing payload byte-identical.
    #[serde(default, skip_serializing_if = "UnpricedUsage::is_zero")]
    pub unpriced_usage: UnpricedUsage,
}
impl ValueQuota {
    pub fn limit_picos(&self) -> Result<i128, ValueError> {
        let micros = unsigned_decimal(&self.limit_usd_micros)?;
        if !matches!(
            self.tariff_policy_id.as_str(),
            TARIFF_POLICY | RESOURCE_TARIFF_POLICY
        ) || micros == 0
            || micros > MAX_LIMIT_MICROS
        {
            return Err(ValueError::InvalidPolicy);
        }
        micros
            .checked_mul(PICOS_PER_MICRO)
            .ok_or(ValueError::Overflow)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ContextInputBasis {
    FreshInput,
    RawInput,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CacheWritePolicy {
    Unavailable,
    FiveMinutesOnly,
    OneHourOnly,
    Both,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutionRates {
    pub input: Option<String>,
    pub output: Option<String>,
    pub cache_read: Option<String>,
    pub cache_write5m: Option<String>,
    pub cache_write1h: Option<String>,
    pub cache_write_policy: CacheWritePolicy,
}
impl ExecutionRates {
    fn rate(raw: &Option<String>) -> Result<Option<i128>, ValueError> {
        raw.as_deref()
            .map(|raw| {
                let value = unsigned_decimal(raw)?;
                if value > i128::from(i64::MAX) {
                    return Err(ValueError::OutOfRange);
                }
                Ok(value)
            })
            .transpose()
    }
    pub fn validate(&self) -> Result<(), ValueError> {
        for rate in [
            &self.input,
            &self.output,
            &self.cache_read,
            &self.cache_write5m,
            &self.cache_write1h,
        ] {
            Self::rate(rate)?;
        }
        if self.input.is_none() || self.output.is_none() {
            return Err(ValueError::PriceUnavailable);
        }
        match self.cache_write_policy {
            CacheWritePolicy::Unavailable => {
                if self.cache_write5m.is_some() || self.cache_write1h.is_some() {
                    return Err(ValueError::InvalidSnapshot);
                }
            }
            CacheWritePolicy::FiveMinutesOnly
                if self.cache_write5m.is_none() || self.cache_write1h.is_some() =>
            {
                return Err(ValueError::InvalidSnapshot);
            }
            CacheWritePolicy::OneHourOnly
                if self.cache_write1h.is_none() || self.cache_write5m.is_some() =>
            {
                return Err(ValueError::InvalidSnapshot);
            }
            CacheWritePolicy::Both
                if self.cache_write5m.is_none() || self.cache_write1h.is_none() =>
            {
                return Err(ValueError::InvalidSnapshot);
            }
            _ => {}
        }
        Ok(())
    }
    pub fn price(&self, tokens: &ValueTokens) -> Result<PricedValue, ValueError> {
        self.validate()?;
        let mut total = 0i128;
        let mut add = |count: u64, rate: Option<i128>| -> Result<(), ValueError> {
            if count == 0 {
                return Ok(());
            }
            let value = i128::from(count)
                .checked_mul(rate.ok_or(ValueError::PriceUnavailable)?)
                .ok_or(ValueError::Overflow)?;
            total = total.checked_add(value).ok_or(ValueError::Overflow)?;
            Ok(())
        };
        add(tokens.fresh_input, Self::rate(&self.input)?)?;
        add(tokens.output, Self::rate(&self.output)?)?;
        add(tokens.cache_read, Self::rate(&self.cache_read)?)?;
        add(tokens.cache_write5m, Self::rate(&self.cache_write5m)?)?;
        add(tokens.cache_write1h, Self::rate(&self.cache_write1h)?)?;
        let unknown_rate = match self.cache_write_policy {
            CacheWritePolicy::Unavailable => None,
            CacheWritePolicy::FiveMinutesOnly => Self::rate(&self.cache_write5m)?,
            CacheWritePolicy::OneHourOnly => Self::rate(&self.cache_write1h)?,
            CacheWritePolicy::Both => Some(
                Self::rate(&self.cache_write5m)?
                    .ok_or(ValueError::PriceUnavailable)?
                    .max(Self::rate(&self.cache_write1h)?.ok_or(ValueError::PriceUnavailable)?),
            ),
        };
        add(tokens.cache_write_unknown, unknown_rate)?;
        Ok(PricedValue {
            usage_picos: total,
            conservative_cache_ttl: tokens.cache_write_unknown > 0
                && self.cache_write_policy == CacheWritePolicy::Both,
        })
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ValueTokens {
    pub fresh_input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write5m: u64,
    pub cache_write1h: u64,
    pub cache_write_unknown: u64,
}
impl ValueTokens {
    pub fn raw_input(&self) -> Result<u64, ValueError> {
        [
            self.cache_read,
            self.cache_write5m,
            self.cache_write1h,
            self.cache_write_unknown,
        ]
        .into_iter()
        .try_fold(self.fresh_input, |sum, n| {
            sum.checked_add(n).ok_or(ValueError::Overflow)
        })
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PricedValue {
    pub usage_picos: i128,
    pub conservative_cache_ttl: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutionModelPrice {
    pub context_input_basis: ContextInputBasis,
    pub long_context_threshold: Option<u64>,
    pub long_context_inclusive: bool,
    #[serde(deserialize_with = "unique_map")]
    pub rates: BTreeMap<String, ExecutionRates>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "unique_map"
    )]
    pub resources: BTreeMap<String, String>,
}
impl ExecutionModelPrice {
    pub fn validate(&self) -> Result<(), ValueError> {
        validate_resource_rates(&self.resources)?;
        if self.long_context_threshold == Some(0)
            || (self.rates.is_empty() && self.resources.is_empty())
            || self.rates.len() > 8
        {
            return Err(ValueError::InvalidSnapshot);
        }
        for (key, rates) in &self.rates {
            if !matches!(
                key.as_str(),
                "standard/base"
                    | "standard/long"
                    | "priority/base"
                    | "priority/long"
                    | "flex/base"
                    | "flex/long"
                    | "ultrafast/base"
                    | "ultrafast/long"
            ) {
                return Err(ValueError::InvalidSnapshot);
            }
            if key.ends_with("/long") && self.long_context_threshold.is_none() {
                return Err(ValueError::InvalidSnapshot);
            }
            rates.validate()?;
        }
        for tier in ["standard", "priority", "flex", "ultrafast"] {
            if self
                .rates
                .keys()
                .any(|key| key.starts_with(&format!("{tier}/")))
                && !self.supports_tier(tier)
            {
                return Err(ValueError::InvalidSnapshot);
            }
        }
        Ok(())
    }
    pub fn price(
        &self,
        effective_tier: &str,
        tokens: &ValueTokens,
    ) -> Result<PricedValue, ValueError> {
        if !matches!(
            effective_tier,
            "standard" | "priority" | "flex" | "ultrafast"
        ) {
            return Err(ValueError::PriceUnavailable);
        }
        let context_input = match self.context_input_basis {
            ContextInputBasis::FreshInput => tokens.fresh_input,
            ContextInputBasis::RawInput => tokens.raw_input()?,
        };
        let long = self.long_context_threshold.is_some_and(|n| {
            if self.long_context_inclusive {
                context_input >= n
            } else {
                context_input > n
            }
        });
        let key = format!("{effective_tier}/{}", if long { "long" } else { "base" });
        self.rates
            .get(&key)
            .ok_or(ValueError::PriceUnavailable)?
            .price(tokens)
    }
    pub fn supports_tier(&self, tier: &str) -> bool {
        self.rates.contains_key(&format!("{tier}/base"))
            && (self.long_context_threshold.is_none()
                || self.rates.contains_key(&format!("{tier}/long")))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PricingSnapshot {
    pub schema_version: u16,
    pub tariff_policy_id: String,
    pub currency: String,
    #[serde(deserialize_with = "unique_map")]
    pub models: BTreeMap<String, ExecutionModelPrice>,
    #[serde(deserialize_with = "unique_map")]
    pub exact_aliases: BTreeMap<String, String>,
}
pub(crate) fn valid_model_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 250 && key.trim() == key && !key.chars().any(char::is_control)
}
impl PricingSnapshot {
    fn validate_fields(&self) -> Result<(), ValueError> {
        if !matches!(
            (self.schema_version, self.tariff_policy_id.as_str()),
            (1, TARIFF_POLICY) | (2, RESOURCE_TARIFF_POLICY)
        ) || (self.schema_version == 1
            && self
                .models
                .values()
                .any(|model| !model.resources.is_empty()))
            || self.currency != "USD"
            || self.models.is_empty()
            || self.models.len() > MAX_MODELS
            || self.exact_aliases.len() > MAX_MODELS * 4
        {
            return Err(ValueError::InvalidSnapshot);
        }
        for (key, price) in &self.models {
            if !valid_model_key(key) {
                return Err(ValueError::InvalidSnapshot);
            }
            price.validate()?;
        }
        for (alias, key) in &self.exact_aliases {
            if !valid_model_key(alias)
                || !self.models.contains_key(key)
                || self.models.contains_key(alias)
            {
                return Err(ValueError::InvalidSnapshot);
            }
        }
        Ok(())
    }
    /// Validates once and returns the canonical serialization whose SHA-256 is
    /// the revision. Callers that also persist the JSON reuse these bytes.
    pub fn canonical_json(&self) -> Result<String, ValueError> {
        self.validate_fields()?;
        let json = serde_json::to_string(self).map_err(|_| ValueError::InvalidSnapshot)?;
        if json.len() > MAX_SNAPSHOT_BYTES {
            return Err(ValueError::InvalidSnapshot);
        }
        Ok(json)
    }
    pub fn revision_of_canonical_json(json: &str) -> String {
        format!("sha256:{:x}", Sha256::digest(json.as_bytes()))
    }
    pub fn revision(&self) -> Result<String, ValueError> {
        Ok(Self::revision_of_canonical_json(&self.canonical_json()?))
    }
    /// Resolves the wire model exactly as the price display does: the name
    /// as sent, then with provider qualifiers and runtime suffixes peeled
    /// (`anthropic.`, `publishers/…/models/`, `-thinking`, `[1m]`, `-v1:0`,
    /// date stamps), each candidate matched as an exact alias or model key.
    pub fn model(&self, effective_model: &str) -> Result<&ExecutionModelPrice, ValueError> {
        self.resolve(effective_model, |key| self.models.get(key))
            .ok_or(ValueError::PriceUnavailable)
    }
    /// [`Self::model`]'s candidate order with a caller-chosen hit test on the
    /// model key each candidate names (after exact aliases). A price set
    /// layered on this snapshot (owner prices) resolves through it exactly as
    /// the materialized overlay would, without cloning the snapshot.
    pub fn resolve<T>(
        &self,
        effective_model: &str,
        mut hit: impl FnMut(&str) -> Option<T>,
    ) -> Option<T> {
        std::iter::once(effective_model.to_string())
            .chain(crate::model_price_catalog::identity_candidates(
                effective_model,
            ))
            .find_map(|candidate| {
                let key = self
                    .exact_aliases
                    .get(&candidate)
                    .map(String::as_str)
                    .unwrap_or(&candidate);
                hit(key)
            })
    }
}

// Serde's default map reader silently accepts repeated model/rate keys.
// Executable snapshots reject them before hashing or persisting anything.
fn unique_map<'de, D, V>(deserializer: D) -> Result<BTreeMap<String, V>, D::Error>
where
    D: serde::Deserializer<'de>,
    V: Deserialize<'de>,
{
    struct Unique<V>(std::marker::PhantomData<V>);
    impl<'de, V: Deserialize<'de>> serde::de::Visitor<'de> for Unique<V> {
        type Value = BTreeMap<String, V>;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("a map with unique keys")
        }
        fn visit_map<M: serde::de::MapAccess<'de>>(
            self,
            mut map: M,
        ) -> Result<Self::Value, M::Error> {
            let mut values = BTreeMap::new();
            while let Some((key, value)) = map.next_entry::<String, V>()? {
                if values.insert(key, value).is_some() {
                    return Err(serde::de::Error::custom("duplicate pricing key"));
                }
            }
            Ok(values)
        }
    }
    deserializer.deserialize_map(Unique(std::marker::PhantomData))
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Cross-repo pricing vectors: the identical digests are pinned in
    /// tokenswitch-client `domain/usage/value_pricing.rs`. A fixture change must land in both repos with both pins.
    #[test]
    fn shared_value_fixtures_match_the_cross_repo_pinned_digests() {
        use sha2::{Digest, Sha256};
        for (name, bytes, pinned) in [
            (
                "share-value-model-identity-v1.json",
                include_bytes!("../tests/fixtures/share-value-model-identity-v1.json").as_slice(),
                "7c708feb01af3cc5c96a33e3e855f1643280b5843fbcaa17064ea087820d597f",
            ),
            (
                "share-value-pricing-v1.json",
                include_bytes!("../tests/fixtures/share-value-pricing-v1.json").as_slice(),
                "a6ffe5e0f1c96b1dc038e12d862176261e7d5626ad606ef7e7e95fa39076716a",
            ),
            (
                "share-value-signed-payload-v1.json",
                include_bytes!("../tests/fixtures/share-value-signed-payload-v1.json").as_slice(),
                "3b770b55c552f9f61ff7f8f1ed011abdd0a00864734890ce5cb86139b8652715",
            ),
        ] {
            assert_eq!(hex::encode(Sha256::digest(bytes)), pinned, "{name} drifted");
        }
    }
    #[test]
    fn model_identity_matches_shared_vectors() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../tests/fixtures/share-value-model-identity-v1.json"
        ))
        .unwrap();
        let rates = ExecutionRates {
            input: Some("1".into()),
            output: Some("1".into()),
            cache_read: None,
            cache_write5m: None,
            cache_write1h: None,
            cache_write_policy: CacheWritePolicy::Unavailable,
        };
        let model = ExecutionModelPrice {
            resources: Default::default(),
            context_input_basis: ContextInputBasis::RawInput,
            long_context_threshold: None,
            long_context_inclusive: false,
            rates: [("standard/base".to_string(), rates)].into_iter().collect(),
        };
        let snapshot = PricingSnapshot {
            schema_version: 1,
            tariff_policy_id: TARIFF_POLICY.into(),
            currency: "USD".into(),
            models: fixture["models"]
                .as_array()
                .unwrap()
                .iter()
                .map(|key| (key.as_str().unwrap().to_string(), model.clone()))
                .collect(),
            exact_aliases: serde_json::from_value(fixture["exactAliases"].clone()).unwrap(),
        };
        for case in fixture["cases"].as_array().unwrap() {
            let observed = case["model"].as_str().unwrap();
            let resolved = snapshot.model(observed).ok().map(|price| {
                snapshot
                    .models
                    .iter()
                    .find(|(_, candidate)| std::ptr::eq(*candidate, price))
                    .map(|(key, _)| key.as_str())
                    .unwrap()
            });
            assert_eq!(resolved, case["expected"].as_str(), "{observed:?}");
        }
    }

    #[test]
    fn protocol_golden_vectors_freeze_snapshot_hash_aliases_and_exact_amounts() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../tests/fixtures/share-value-pricing-v1.json"
        ))
        .unwrap();
        let snapshot: PricingSnapshot =
            serde_json::from_value(fixture["snapshot"].clone()).unwrap();
        assert_eq!(
            snapshot.revision().unwrap(),
            fixture["revision"].as_str().unwrap()
        );
        for vector in fixture["vectors"].as_array().unwrap() {
            let tokens: ValueTokens = serde_json::from_value(vector["tokens"].clone()).unwrap();
            let price = snapshot
                .model(vector["model"].as_str().unwrap())
                .unwrap()
                .price(vector["tier"].as_str().unwrap(), &tokens)
                .unwrap();
            assert_eq!(
                price.usage_picos.to_string(),
                vector["picos"].as_str().unwrap(),
                "{}",
                vector["name"]
            );
            assert_eq!(
                price.conservative_cache_ttl,
                vector["conservative"].as_bool().unwrap()
            );
        }
        assert!(snapshot.model("guessed-model-family").is_err());
        assert!(
            snapshot
                .model("text-model")
                .unwrap()
                .price("priority", &ValueTokens::default())
                .is_err()
        );
    }
    fn rates() -> ExecutionRates {
        ExecutionRates {
            input: Some("3000000".into()),
            output: Some("15000000".into()),
            cache_read: Some("300000".into()),
            cache_write5m: Some("3750000".into()),
            cache_write1h: Some("6000000".into()),
            cache_write_policy: CacheWritePolicy::Both,
        }
    }
    #[test]
    fn ultrafast_is_independently_priced_and_never_borrows_legacy_rates() {
        let mut price = ExecutionModelPrice {
            resources: Default::default(),
            context_input_basis: ContextInputBasis::RawInput,
            long_context_threshold: None,
            long_context_inclusive: false,
            rates: BTreeMap::from([
                ("standard/base".into(), rates()),
                ("priority/base".into(), rates()),
            ]),
        };
        let tokens = ValueTokens {
            fresh_input: 10,
            output: 2,
            ..Default::default()
        };
        assert_eq!(
            price.price("ultrafast", &tokens),
            Err(ValueError::PriceUnavailable)
        );
        let mut ultrafast = rates();
        ultrafast.input = Some("12000000".into());
        ultrafast.output = Some("60000000".into());
        price.rates.insert("ultrafast/base".into(), ultrafast);
        price.validate().unwrap();
        assert_eq!(
            price.price("ultrafast", &tokens).unwrap().usage_picos,
            240_000_000
        );
        let encoded = serde_json::to_string(&price).unwrap();
        let decoded: ExecutionModelPrice = serde_json::from_str(&encoded).unwrap();
        decoded.validate().unwrap();
        assert_eq!(
            decoded.price("ultrafast", &tokens),
            price.price("ultrafast", &tokens)
        );
    }

    #[test]
    fn exact_picos_keep_sub_micro_requests_and_real_zero_separate_from_missing() {
        let r = rates();
        let t = ValueTokens {
            fresh_input: 1000,
            output: 1000,
            ..Default::default()
        };
        assert_eq!(r.price(&t).unwrap().usage_picos, 18_000_000_000);
        let mut tiny = r.clone();
        tiny.input = Some("1".into());
        assert_eq!(
            tiny.price(&ValueTokens {
                fresh_input: 1,
                ..Default::default()
            })
            .unwrap()
            .usage_picos,
            1
        );
        tiny.input = Some("0".into());
        assert_eq!(tiny.price(&t).unwrap().usage_picos, 15_000_000_000);
        tiny.input = None;
        assert_eq!(tiny.price(&t), Err(ValueError::PriceUnavailable));
    }
    #[test]
    fn unknown_cache_ttl_uses_proven_upper_bound_without_double_counting() {
        let mut r = rates();
        let t = ValueTokens {
            cache_write_unknown: 4,
            ..Default::default()
        };
        assert_eq!(
            r.price(&t).unwrap(),
            PricedValue {
                usage_picos: 24_000_000,
                conservative_cache_ttl: true
            }
        );
        r.cache_write_policy = CacheWritePolicy::FiveMinutesOnly;
        r.cache_write1h = None;
        assert_eq!(r.price(&t).unwrap().usage_picos, 15_000_000);
        let t = ValueTokens {
            cache_write1h: 1,
            ..Default::default()
        };
        assert_eq!(r.price(&t), Err(ValueError::PriceUnavailable));
    }
    #[test]
    fn raw_context_and_strict_tiers_do_not_underprice_cache_heavy_requests() {
        let mut long = rates();
        long.input = Some("6000000".into());
        let p = ExecutionModelPrice {
            resources: Default::default(),
            context_input_basis: ContextInputBasis::RawInput,
            long_context_threshold: Some(200_000),
            long_context_inclusive: false,
            rates: BTreeMap::from([
                ("standard/base".into(), rates()),
                ("standard/long".into(), long),
            ]),
        };
        let t = ValueTokens {
            fresh_input: 100,
            cache_read: 200_000,
            ..Default::default()
        };
        assert_eq!(p.price("standard", &t).unwrap().usage_picos, 60_600_000_000);
        assert_eq!(p.price("priority", &t), Err(ValueError::PriceUnavailable));
        assert_eq!(p.price("auto", &t), Err(ValueError::PriceUnavailable));
    }
    #[test]
    fn wire_decimals_and_limits_are_bounded_and_exact() {
        for raw in ["", "-1", "+1", "01", "1.0", " 1", "1e6"] {
            assert!(unsigned_decimal(raw).is_err());
        }
        assert_eq!(
            ValueQuota {
                unpriced_usage: Default::default(),
                limit_usd_micros: "10000000".into(),
                tariff_policy_id: TARIFF_POLICY.into()
            }
            .limit_picos()
            .unwrap(),
            10 * PICOS_PER_USD
        );
        assert!(
            ValueQuota {
                unpriced_usage: Default::default(),
                limit_usd_micros: "0".into(),
                tariff_policy_id: TARIFF_POLICY.into()
            }
            .limit_picos()
            .is_err()
        );
    }
    #[test]
    fn snapshots_are_canonical_bounded_and_reject_duplicate_keys() {
        let snapshot = PricingSnapshot {
            schema_version: 1,
            tariff_policy_id: TARIFF_POLICY.into(),
            currency: "USD".into(),
            models: BTreeMap::from([(
                "test-model".into(),
                ExecutionModelPrice {
                    resources: Default::default(),
                    context_input_basis: ContextInputBasis::RawInput,
                    long_context_threshold: None,
                    long_context_inclusive: false,
                    rates: BTreeMap::from([("standard/base".into(), rates())]),
                },
            )]),
            exact_aliases: BTreeMap::new(),
        };
        let encoded = serde_json::to_string(&snapshot).unwrap();
        assert_eq!(
            snapshot.revision().unwrap(),
            serde_json::from_str::<PricingSnapshot>(&encoded)
                .unwrap()
                .revision()
                .unwrap()
        );
        let duplicate = encoded.replace(
            "\"standard/base\":",
            &format!(
                "\"standard/base\":{},\"standard/base\":",
                serde_json::to_string(&rates()).unwrap()
            ),
        );
        assert!(serde_json::from_str::<PricingSnapshot>(&duplicate).is_err());
        let mut corrupt = snapshot;
        corrupt
            .exact_aliases
            .insert("test-model".into(), "missing".into());
        assert!(corrupt.revision().is_err());
    }
}
