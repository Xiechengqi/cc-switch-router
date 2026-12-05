//! The signed Gemini execution identity. Both peers validate the Profile/Driver
//! pair; a compatibility ProviderType or a presentation identity is ambiguous.
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GeminiIngress {
    pub profile_id: String,
    pub driver_id: String,
}

impl GeminiIngress {
    pub fn matches_provider(&self, provider_type: &str) -> bool {
        match (self.profile_id.as_str(), self.driver_id.as_str()) {
            ("gemini.antigravity_oauth", "special.antigravity_oauth") => {
                provider_type == "antigravity_oauth"
            }
            ("gemini.google_api_key" | "gemini.custom_http", "http.gemini_native") => {
                provider_type == "gemini"
            }
            ("gemini.custom_http", "http.openai_chat" | "http.openai_responses") => {
                provider_type == "codex"
            }
            ("gemini.custom_http", "http.anthropic_messages") => {
                matches!(provider_type, "claude" | "claude_auth")
            }
            _ => false,
        }
    }

    pub fn generation_methods(&self) -> &'static [&'static str] {
        match (self.profile_id.as_str(), self.driver_id.as_str()) {
            ("gemini.antigravity_oauth", "special.antigravity_oauth") => {
                &["generateContent", "streamGenerateContent", "countTokens"]
            }
            ("gemini.google_api_key" | "gemini.custom_http", "http.gemini_native") => {
                &["generateContent", "streamGenerateContent", "countTokens"]
            }
            (
                "gemini.custom_http",
                "http.openai_chat" | "http.openai_responses" | "http.anthropic_messages",
            ) => &["generateContent", "streamGenerateContent"],
            _ => &[],
        }
    }

    pub fn accepts_action(&self, action: &str) -> bool {
        let methods = self.generation_methods();
        methods.contains(&action)
            || (!methods.is_empty()
                && self.driver_id == "http.gemini_native"
                && matches!(action, "embedContent" | "batchEmbedContents"))
    }
}

use crate::models::{
    ShareAppProvider, ShareAppProviders, ShareDescriptor, ShareRuntimeSnapshotResponse,
};

impl ShareAppProvider {
    pub fn verified_gemini_ingress(&self) -> Option<&GeminiIngress> {
        let binding = self.gemini_ingress.as_ref()?;
        (self.app == "gemini"
            && !self.id.trim().is_empty()
            && binding.matches_provider(self.provider_type.as_deref()?))
        .then_some(binding)
    }
}

/// Apply the static, authenticated descriptor before persisting any availability or ACL.
pub fn normalize_descriptor(share: &mut ShareDescriptor) {
    let bound = share.bindings.get("gemini");
    let unique_bound = bound.is_some_and(|id| {
        share
            .app_providers
            .gemini
            .iter()
            .filter(|p| &p.id == id)
            .count()
            == 1
    });
    let siblings = share
        .app_providers
        .claude
        .iter()
        .chain(&share.app_providers.codex)
        .filter(|p| {
            p.is_current
                && matches!(p.app.as_str(), "claude" | "codex")
                && share.bindings.get(&p.app) == Some(&p.id)
        })
        .filter_map(|p| p.bundle_id.as_deref())
        .filter(|id| !id.trim().is_empty())
        .collect::<Vec<_>>();
    share.app_providers.gemini.retain(|p| {
        p.verified_gemini_ingress().is_some()
            && if p.is_current {
                unique_bound && bound == Some(&p.id)
            } else {
                bound.is_none()
                    && p.bundle_id
                        .as_deref()
                        .is_some_and(|id| siblings.contains(&id))
            }
    });
    // A bundle has just one member per client API. Conflicting candidate rows
    // cannot authorize an edit when there is no current Gemini binding.
    if bound.is_none() && share.app_providers.gemini.len() > 1 {
        share.app_providers.gemini.clear();
    }
    let mut current = share.app_providers.gemini.iter().filter(|p| p.is_current);
    let active = current.next().filter(|_| current.next().is_none());
    share.support.gemini &= active.is_some_and(|p| p.enabled);
    if !share.support.gemini {
        share.app_runtimes.gemini = None;
        share.app_availability.gemini = None;
        share.model_health.gemini.clear();
    }
    if active.is_none() {
        share.bindings.remove("gemini");
        if share.app_type == "gemini"
            && let Some((app, id)) = share.bindings.iter().next()
        {
            share.app_type = app.clone();
            share.provider_id = Some(id.clone());
            share.upstream_provider = match app.as_str() {
                "claude" => share.app_runtimes.claude.clone(),
                "codex" => share.app_runtimes.codex.clone(),
                _ => None,
            };
        }
    }
    if share.app_providers.gemini.is_empty() {
        for provider in share
            .app_providers
            .claude
            .iter_mut()
            .chain(&mut share.app_providers.codex)
        {
            provider.supported_apps.retain(|app| app != "gemini");
        }
    }
}

/// Runtime refreshes supply observations. Binding identity, enablement and
/// configurable siblings come exclusively from the last accepted descriptor.
pub fn reconcile_runtime(snapshot: &mut ShareRuntimeSnapshotResponse, stored: &ShareAppProviders) {
    let incoming = std::mem::take(&mut snapshot.app_providers.gemini);
    snapshot.app_providers.gemini = stored
        .gemini
        .iter()
        .filter(|p| p.verified_gemini_ingress().is_some())
        .cloned()
        .map(|mut p| {
            if let Some(observed) = incoming.iter().find(|o| {
                o.id == p.id
                    && o.bundle_id == p.bundle_id
                    && o.verified_gemini_ingress() == p.verified_gemini_ingress()
            }) {
                p.quota = observed.quota.clone();
                p.quota_percent = observed.quota_percent;
                p.quota_blocked = observed.quota_blocked;
                p.health = observed.health.clone();
                p.available = observed.available;
                p.subscription_level = observed.subscription_level.clone();
                p.subscription_expires_at = observed.subscription_expires_at.clone();
                p.subscription_remaining_ms = observed.subscription_remaining_ms;
            }
            p
        })
        .collect();
    let current = snapshot
        .app_providers
        .gemini
        .iter()
        .find(|p| p.is_current && p.enabled);
    if !current.is_some_and(|p| {
        incoming.iter().any(|o| {
            o.is_current
                && o.id == p.id
                && o.bundle_id == p.bundle_id
                && o.verified_gemini_ingress() == p.verified_gemini_ingress()
        })
    }) {
        snapshot.app_runtimes.gemini = None;
        snapshot.support.gemini = false;
        snapshot.model_health.gemini.clear();
        snapshot
            .manual_model_health
            .retain(|obs| obs.app_type != "gemini");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gemini_ingress_v1_wire_matrix() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Row {
            profile_id: String,
            driver_id: String,
            provider_type: String,
            count_tokens: bool,
            embed_content: bool,
        }
        let rows: Vec<Row> = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/gemini-ingress-v1.json"
        )))
        .unwrap();
        for row in rows {
            let binding = GeminiIngress {
                profile_id: row.profile_id,
                driver_id: row.driver_id,
            };
            assert!(binding.matches_provider(&row.provider_type), "{binding:?}");
            assert!(binding.accepts_action("generateContent"));
            assert!(binding.accepts_action("streamGenerateContent"));
            assert_eq!(binding.accepts_action("countTokens"), row.count_tokens);
            assert_eq!(binding.accepts_action("embedContent"), row.embed_content);
            assert_eq!(
                binding.accepts_action("batchEmbedContents"),
                row.embed_content
            );
            assert!(!binding.accepts_action("unknownAction"));
            assert!(!binding.matches_provider("grok_oauth"));
        }
        for (profile, driver, provider_type) in [
            (
                "gemini.google_oauth",
                "oauth.gemini_code_assist",
                "gemini_cli",
            ),
            ("gemini.google_api_key", "http.openai_chat", "codex"),
            ("gemini.custom_http", "special.agy", "agy_oauth"),
            (
                "gemini.antigravity_oauth",
                "special.antigravity",
                "antigravity_oauth",
            ),
            ("gemini.antigravity_cli", "special.agy", "agy_oauth"),
            ("gemini.grok_oauth", "http.gemini_native", "gemini"),
            ("gemini.legacy_compat", "http.openai_chat", "codex"),
        ] {
            let binding = GeminiIngress {
                profile_id: profile.into(),
                driver_id: driver.into(),
            };
            assert!(!binding.matches_provider(provider_type));
            assert!(binding.generation_methods().is_empty());
            assert!(!binding.accepts_action("embedContent"));
        }
    }
}
