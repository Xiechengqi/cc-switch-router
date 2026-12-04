use std::ops::Deref;
use std::path::Path;

use anyhow::Result;

use crate::secret_ring::{KeyRingSpec, SecretRing};

#[cfg(test)]
const KEY_FILE: &str = "market-payment-master-key";
#[cfg(test)]
const KEY_RING_ENV: &str = "TOKENSWITCH_ROUTER_MARKET_PAYMENT_MASTER_KEYS";
#[cfg(test)]
const SINGLE_KEY_ENV: &str = "TOKENSWITCH_ROUTER_MARKET_PAYMENT_MASTER_KEY";

const SPEC: KeyRingSpec = KeyRingSpec {
    label: "market payment",
    key_file: "market-payment-master-key",
    ring_env: "TOKENSWITCH_ROUTER_MARKET_PAYMENT_MASTER_KEYS",
    single_env: "TOKENSWITCH_ROUTER_MARKET_PAYMENT_MASTER_KEY",
};

/// The market payment key ring (see [`SecretRing`]). Payment credentials and
/// voucher codes are sealed with it; nothing else shares its keys.
#[derive(Clone)]
pub(super) struct PaymentCipher(SecretRing);

impl Deref for PaymentCipher {
    type Target = SecretRing;

    fn deref(&self) -> &SecretRing {
        &self.0
    }
}

impl PaymentCipher {
    /// Load the key ring: `TOKENSWITCH_ROUTER_MARKET_PAYMENT_MASTER_KEYS`,
    /// else `..._MASTER_KEY`, else the data-dir key file (generated only when
    /// no credentials exist yet).
    pub(super) fn load(data_dir: &Path, secrets_exist: bool) -> Result<Self> {
        SecretRing::load(&SPEC, data_dir, secrets_exist).map(Self)
    }

    #[cfg(test)]
    pub(super) fn for_test() -> Self {
        Self::for_test_ring(&[(1, 23)])
    }

    #[cfg(test)]
    pub(super) fn for_test_ring(entries: &[(i64, u8)]) -> Self {
        Self(SecretRing::for_test_ring(SPEC.label, entries))
    }
}

pub(super) fn aad(
    channel_id: &str,
    revision: i64,
    merchant_fingerprint: &str,
    kind: &str,
) -> String {
    format!("market-payment:v1:{channel_id}:{revision}:{merchant_fingerprint}:{kind}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secrets_are_bound_to_merchant_and_revision() {
        let cipher = PaymentCipher::for_test();
        let context = aad("channel", 1, "merchant-1", "api");
        let (ciphertext, nonce) = cipher.seal("secret", &context).unwrap();
        assert_eq!(
            cipher
                .open(&ciphertext, &nonce, &context, 1)
                .unwrap()
                .as_str(),
            "secret"
        );
        assert!(
            cipher
                .open(
                    &ciphertext,
                    &nonce,
                    &aad("channel", 2, "merchant-1", "api"),
                    1
                )
                .is_err()
        );
        assert!(
            cipher
                .open(
                    &ciphertext,
                    &nonce,
                    &aad("channel", 1, "merchant-2", "api"),
                    1
                )
                .is_err()
        );
        assert!(cipher.open(&ciphertext, &nonce, &context, 2).is_err());
    }

    #[test]
    fn key_ring_opens_old_versions_and_seals_with_the_newest() {
        let old = PaymentCipher::for_test_ring(&[(1, 7)]);
        let ring = PaymentCipher::for_test_ring(&[(1, 7), (2, 9)]);
        assert_eq!(ring.version, 2);
        let context = aad("channel", 1, "merchant", "api");
        let (ciphertext, nonce) = old.seal("secret", &context).unwrap();
        assert_eq!(
            ring.open(&ciphertext, &nonce, &context, 1)
                .unwrap()
                .as_str(),
            "secret"
        );
        let (resealed, renonce) = ring.seal("secret", &context).unwrap();
        assert!(old.open(&resealed, &renonce, &context, 2).is_err());
        assert_eq!(
            ring.open(&resealed, &renonce, &context, 2)
                .unwrap()
                .as_str(),
            "secret"
        );
    }

    #[test]
    fn missing_key_file_is_never_regenerated_under_existing_secrets() {
        let dir = std::env::temp_dir().join(format!("ccr-key-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // Environment overrides would make this test non-deterministic.
        if std::env::var(KEY_RING_ENV).is_ok() || std::env::var(SINGLE_KEY_ENV).is_ok() {
            return;
        }
        assert!(PaymentCipher::load(&dir, true).is_err());
        assert!(!dir.join(KEY_FILE).exists());
        let created = PaymentCipher::load(&dir, false).unwrap();
        assert_eq!(created.version, 1);
        let reloaded = PaymentCipher::load(&dir, true).unwrap();
        let context = aad("c", 1, "m", "api");
        let (ciphertext, nonce) = created.seal("s", &context).unwrap();
        assert_eq!(
            reloaded
                .open(&ciphertext, &nonce, &context, 1)
                .unwrap()
                .as_str(),
            "s"
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}
