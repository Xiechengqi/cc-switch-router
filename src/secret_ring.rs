//! Versioned XChaCha20-Poly1305 key rings for secrets stored in the database.
//!
//! Each ring is its own key domain with its own key file and env overrides
//! ([`KeyRingSpec`]); rings never share keys. New secrets are sealed with the
//! highest version; each stored secret is opened with the version recorded
//! beside it, so a key can be rotated by adding a version, re-wrapping, then
//! retiring the old one.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;

use anyhow::{Context, Result, bail};
use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand::RngCore;
use zeroize::{Zeroize, Zeroizing};

use crate::error::AppError;

const NONCE_LEN: usize = 24;

/// Where one key ring lives.
#[derive(Clone, Copy, Debug)]
pub struct KeyRingSpec {
    /// Human name used in errors, e.g. "market payment".
    pub label: &'static str,
    /// File name inside the data dir, generated on first use.
    pub key_file: &'static str,
    /// `"2:<key>,1:<key>"`: explicit versions.
    pub ring_env: &'static str,
    /// Version 1 override.
    pub single_env: &'static str,
}

#[derive(Clone)]
pub struct SecretRing {
    label: &'static str,
    keys: Arc<BTreeMap<i64, Zeroizing<[u8; 32]>>>,
    pub version: i64,
}

impl SecretRing {
    /// Load the key ring.
    ///
    /// * `ring_env="2:<key>,1:<key>"` provides explicit versions.
    /// * Otherwise version 1 comes from `single_env` or the data-dir key
    ///   file. The file is generated only when no secrets exist yet;
    ///   regenerating it under existing secrets would silently orphan them.
    pub fn load(spec: &KeyRingSpec, data_dir: &Path, secrets_exist: bool) -> Result<Self> {
        let label = spec.label;
        let mut keys = BTreeMap::new();
        if let Ok(ring) = std::env::var(spec.ring_env) {
            for entry in ring
                .split(',')
                .map(str::trim)
                .filter(|entry| !entry.is_empty())
            {
                let (version, key) = entry
                    .split_once(':')
                    .context("master key ring entries must be <version>:<key>")?;
                let version = version
                    .trim()
                    .parse::<i64>()
                    .ok()
                    .filter(|version| *version > 0)
                    .context("master key version must be a positive integer")?;
                if keys.insert(version, parse_key(key)?).is_some() {
                    bail!("duplicate {label} master key version {version}");
                }
            }
        }
        if !keys.contains_key(&1) {
            if let Ok(configured) = std::env::var(spec.single_env) {
                keys.insert(
                    1,
                    parse_key(&configured)
                        .with_context(|| format!("invalid {label} master key override"))?,
                );
            } else {
                let path = data_dir.join(spec.key_file);
                if path.exists() {
                    crate::secure_file::enforce_file_mode(&path, 0o600)
                        .with_context(|| format!("protect {label} key: {}", path.display()))?;
                    let encoded = Zeroizing::new(
                        fs::read_to_string(&path)
                            .with_context(|| format!("read {label} key"))?,
                    );
                    keys.insert(
                        1,
                        parse_key(&encoded).with_context(|| format!("invalid {label} key file"))?,
                    );
                } else if keys.is_empty() {
                    if secrets_exist {
                        bail!(
                            "{label} master key {} is missing but encrypted secrets exist; \
                             restore the key file or set {}",
                            path.display(),
                            spec.single_env
                        );
                    }
                    let mut generated = Zeroizing::new([0_u8; 32]);
                    rand::rngs::OsRng.fill_bytes(generated.as_mut());
                    let encoded = Zeroizing::new(format!("{}\n", hex::encode(generated.as_ref())));
                    crate::secure_file::atomic_create_file_mode(&path, encoded.as_bytes(), 0o600)
                        .with_context(|| format!("create {label} key: {}", path.display()))?;
                    keys.insert(1, generated);
                }
            }
        }
        let version = *keys
            .keys()
            .next_back()
            .with_context(|| format!("no {label} master key"))?;
        Ok(Self {
            label,
            keys: Arc::new(keys),
            version,
        })
    }

    /// A ring of fixed keys `(version, byte)` (each key is `[byte; 32]`).
    #[cfg(test)]
    pub fn for_test_ring(label: &'static str, entries: &[(i64, u8)]) -> Self {
        let keys = entries
            .iter()
            .map(|(version, byte)| (*version, Zeroizing::new([*byte; 32])))
            .collect::<BTreeMap<_, _>>();
        let version = *keys.keys().next_back().unwrap();
        Self {
            label,
            keys: Arc::new(keys),
            version,
        }
    }

    pub fn seal(&self, secret: &str, aad: &str) -> Result<(String, String), AppError> {
        self.seal_bytes(secret.as_bytes(), aad)
    }

    pub fn seal_bytes(&self, secret: &[u8], aad: &str) -> Result<(String, String), AppError> {
        let label = self.label;
        let key = self
            .keys
            .get(&self.version)
            .ok_or_else(|| AppError::Internal(format!("{label} key unavailable")))?;
        let cipher = XChaCha20Poly1305::new((&**key).into());
        let mut nonce = [0_u8; NONCE_LEN];
        rand::rngs::OsRng.fill_bytes(&mut nonce);
        let ciphertext = cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: secret,
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| AppError::Internal(format!("encrypt {label} secret failed")))?;
        let encoder = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        Ok((encoder.encode(ciphertext), encoder.encode(nonce)))
    }

    pub fn open(
        &self,
        ciphertext: &str,
        nonce: &str,
        aad: &str,
        key_version: i64,
    ) -> Result<Zeroizing<String>, AppError> {
        let label = self.label;
        let key = self
            .keys
            .get(&key_version)
            .ok_or_else(|| AppError::Internal(format!("{label} key version unavailable")))?;
        let encoder = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let encrypted = encoder
            .decode(ciphertext)
            .map_err(|_| AppError::Internal(format!("invalid {label} ciphertext")))?;
        let nonce = encoder
            .decode(nonce)
            .map_err(|_| AppError::Internal(format!("invalid {label} nonce")))?;
        if nonce.len() != NONCE_LEN {
            return Err(AppError::Internal(format!("invalid {label} nonce length")));
        }
        let cipher = XChaCha20Poly1305::new((&**key).into());
        let mut plaintext = cipher
            .decrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: &encrypted,
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| AppError::Internal(format!("{label} secret authentication failed")))?;
        let decoded = String::from_utf8(plaintext.clone())
            .map(Zeroizing::new)
            .map_err(|_| AppError::Internal(format!("invalid {label} secret encoding")));
        plaintext.zeroize();
        decoded
    }

    /// Keyed lookup tags for `value` under `domain`, newest key first. Each
    /// key version yields its own tag, so a stored tag stays findable after a
    /// new version is added.
    pub fn lookup_tags(&self, domain: &str, value: &str) -> Vec<String> {
        use hmac::{Hmac, Mac};
        self.keys
            .iter()
            .rev()
            .filter_map(|(_, key)| {
                let mut mac = <Hmac<sha2::Sha256> as Mac>::new_from_slice(key.as_ref()).ok()?;
                mac.update(domain.as_bytes());
                mac.update(&[0]);
                mac.update(value.as_bytes());
                Some(hex::encode(mac.finalize().into_bytes()))
            })
            .collect()
    }
}

fn parse_key(value: &str) -> Result<Zeroizing<[u8; 32]>> {
    let raw = value.trim();
    let mut decoded = Zeroizing::new(
        if raw.len() == 64 && raw.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            hex::decode(raw).context("invalid hex key")?
        } else {
            base64::engine::general_purpose::STANDARD
                .decode(raw)
                .or_else(|_| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(raw))
                .context("key must be hex or base64")?
        },
    );
    if decoded.len() != 32 {
        bail!("master key must contain 32 bytes");
    }
    let mut key = Zeroizing::new([0_u8; 32]);
    key.copy_from_slice(&decoded);
    decoded.zeroize();
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC: KeyRingSpec = KeyRingSpec {
        label: "test ring",
        key_file: "test-ring-master-key",
        ring_env: "TOKENSWITCH_ROUTER_TEST_RING_MASTER_KEYS",
        single_env: "TOKENSWITCH_ROUTER_TEST_RING_MASTER_KEY",
    };

    #[test]
    fn rings_with_different_keys_cannot_open_each_other() {
        let a = SecretRing::for_test_ring("a", &[(1, 7)]);
        let b = SecretRing::for_test_ring("b", &[(1, 8)]);
        let (ciphertext, nonce) = a.seal("secret", "aad").unwrap();
        assert!(b.open(&ciphertext, &nonce, "aad", 1).is_err());
        assert_eq!(
            a.open(&ciphertext, &nonce, "aad", 1).unwrap().as_str(),
            "secret"
        );
        assert!(a.open(&ciphertext, &nonce, "other", 1).is_err());
    }

    #[test]
    fn missing_key_file_is_never_regenerated_under_existing_secrets() {
        let dir = std::env::temp_dir().join(format!("ccr-ring-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(SecretRing::load(&SPEC, &dir, true).is_err());
        assert!(!dir.join(SPEC.key_file).exists());
        let created = SecretRing::load(&SPEC, &dir, false).unwrap();
        assert_eq!(created.version, 1);
        let reloaded = SecretRing::load(&SPEC, &dir, true).unwrap();
        let (ciphertext, nonce) = created.seal("s", "aad").unwrap();
        assert_eq!(
            reloaded
                .open(&ciphertext, &nonce, "aad", 1)
                .unwrap()
                .as_str(),
            "s"
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}
