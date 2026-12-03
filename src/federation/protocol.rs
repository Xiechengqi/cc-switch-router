//! Wire signatures use UTF-8 JSON arrays in the exact order below. Each action has
//! its own signing domain. A peer referral carries no proof of liveness.
use anyhow::{Result, ensure};
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const VERSION: u8 = 1;
pub const EXIT_TTL: i64 = 600;
pub const MAX_ROTATIONS: usize = 8;
const SKEW: i64 = 90;

pub fn valid_revision(value: u64) -> bool {
    (1..(1u64 << 53)).contains(&value)
}

pub fn public_key(key: &SigningKey) -> String {
    hex::encode(key.verifying_key().to_bytes())
}

pub fn valid_key(public: &str) -> bool {
    hex::decode(public)
        .ok()
        .and_then(|v| <[u8; 32]>::try_from(v).ok())
        .is_some_and(|bytes| {
            hex::encode(bytes) == public && VerifyingKey::from_bytes(&bytes).is_ok()
        })
}

pub fn peer_id(public: &str) -> String {
    hex::encode(Sha256::digest(
        hex::decode(public).expect("validated public key"),
    ))
}

fn sign(key: &SigningKey, bytes: &[u8]) -> String {
    hex::encode(key.sign(bytes).to_bytes())
}

fn verify(public: &str, signature: &str, bytes: &[u8]) -> Result<()> {
    let key = VerifyingKey::from_bytes(
        &hex::decode(public)?
            .try_into()
            .map_err(|_| anyhow::anyhow!("invalid key length"))?,
    )?;
    ensure!(
        hex::encode(key.as_bytes()) == public,
        "noncanonical public key"
    );
    key.verify_strict(bytes, &Signature::from_slice(&hex::decode(signature)?)?)?;
    Ok(())
}

pub fn valid_name(name: &str) -> bool {
    name.chars().count() <= 60
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || " ._()-".contains(c))
}

pub fn valid_challenge(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rotation {
    pub old: String,
    pub new: String,
    pub revision: u64,
    old_signature: String,
    new_signature: String,
}

impl Rotation {
    fn bytes(origin: &str, old: &str, new: &str, revision: u64) -> Vec<u8> {
        serde_json::to_vec(&(
            "tokenswitch/federation/rotate/v1",
            origin,
            old,
            new,
            revision,
        ))
        .unwrap()
    }

    pub fn issue(origin: &str, old: &SigningKey, new: &SigningKey, revision: u64) -> Self {
        let (a, b) = (public_key(old), public_key(new));
        let bytes = Self::bytes(origin, &a, &b, revision);
        Self {
            old: a,
            new: b,
            revision,
            old_signature: sign(old, &bytes),
            new_signature: sign(new, &bytes),
        }
    }

    pub fn links(&self, origin: &str) -> bool {
        let bytes = Self::bytes(origin, &self.old, &self.new, self.revision);
        verify(&self.old, &self.old_signature, &bytes).is_ok()
            && verify(&self.new, &self.new_signature, &bytes).is_ok()
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Proof {
    pub version: u8,
    pub origin: String,
    pub public_key: String,
    pub name: String,
    pub revision: u64,
    pub ready: bool,
    pub challenge: String,
    pub issued_at: i64,
    pub rotations: Vec<Rotation>,
    signature: String,
}

impl Proof {
    fn bytes(&self) -> Vec<u8> {
        serde_json::to_vec(&(
            "tokenswitch/federation/probe/v1",
            self.version,
            &self.origin,
            &self.public_key,
            &self.name,
            self.revision,
            self.ready,
            &self.challenge,
            self.issued_at,
        ))
        .unwrap()
    }

    pub fn issue(
        owner: &super::Local,
        origin: &str,
        name: String,
        ready: bool,
        challenge: String,
        now: i64,
    ) -> Self {
        let key = owner.key();
        let mut proof = Self {
            version: VERSION,
            origin: origin.into(),
            public_key: public_key(&key),
            name,
            revision: owner.revision,
            ready,
            challenge,
            issued_at: now,
            rotations: owner.rotations.clone(),
            signature: String::new(),
        };
        proof.signature = sign(&key, &proof.bytes());
        proof
    }

    pub fn check(&self, origin: &str, challenge: &str, now: i64) -> Result<()> {
        ensure!(
            self.version == VERSION
                && self.origin == origin
                && self.challenge == challenge
                && valid_challenge(challenge)
                && self.issued_at.abs_diff(now) <= SKEW as u64
                && valid_revision(self.revision)
                && (valid_name(&self.name)
                    || origin.strip_prefix("https://") == Some(self.name.as_str()))
                && !self.name.is_empty()
                && self.rotations.len() <= MAX_ROTATIONS,
            "invalid identity response"
        );
        verify(&self.public_key, &self.signature, &self.bytes())
    }

    pub fn continues(&self, pinned: &str, revision: u64) -> bool {
        if pinned == self.public_key {
            return true;
        }
        let mut key = pinned;
        let mut high = revision;
        for link in &self.rotations {
            if link.old == key
                && link.revision > high
                && link.revision <= self.revision
                && link.links(&self.origin)
            {
                key = &link.new;
                high = link.revision;
            }
        }
        key == self.public_key
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Withdrawal {
    pub origin: String,
    pub public_key: String,
    pub revision: u64,
    pub issued_at: i64,
    signature: String,
}

impl Withdrawal {
    fn bytes(&self) -> Vec<u8> {
        serde_json::to_vec(&(
            "tokenswitch/federation/leave/v1",
            &self.origin,
            &self.public_key,
            self.revision,
            self.issued_at,
        ))
        .unwrap()
    }
    pub fn issue(origin: &str, key: &SigningKey, revision: u64, now: i64) -> Self {
        let mut exit = Self {
            origin: origin.into(),
            public_key: public_key(key),
            revision,
            issued_at: now,
            signature: String::new(),
        };
        exit.signature = sign(key, &exit.bytes());
        exit
    }
    pub fn fresh(&self, now: i64) -> bool {
        (now.saturating_sub(EXIT_TTL)..=now.saturating_add(SKEW)).contains(&self.issued_at)
    }
    pub fn valid(&self, now: i64) -> bool {
        valid_revision(self.revision)
            && self.fresh(now)
            && verify(&self.public_key, &self.signature, &self.bytes()).is_ok()
    }
}

#[derive(Default, Serialize, Deserialize)]
pub struct Exchange {
    pub origins: Vec<String>,
    pub withdrawals: Vec<Withdrawal>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Notice {
    Join { origin: String },
    Leave { withdrawal: Withdrawal },
}
