//! The identity file selects a generation of the peer cache. Routine probes
//! only replace that cache. A policy/key change prepares a new generation
//! before switching the identity file, making either side of a crash readable.
use super::{Disk, Local, MAX_PEERS, MAX_RETIRED, Peer, RetiredPin, protocol};
use crate::secure_file::{atomic_create_file_mode, atomic_replace_file_mode, enforce_file_mode};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
struct IdentityFile {
    version: u8,
    owner: Local,
}

#[derive(Serialize, Deserialize)]
struct Records<P, R> {
    peers: P,
    retired: R,
}

fn peer_file(identity: &Path, revision: u64) -> PathBuf {
    identity.with_file_name(format!("peers-{revision}.json"))
}

fn read<T: DeserializeOwned>(path: &Path, limit: u64) -> Result<T> {
    ensure!(
        fs::metadata(path)?.len() <= limit,
        "discovery file exceeds size limit"
    );
    enforce_file_mode(path, 0o600)?;
    serde_json::from_slice(&fs::read(path)?)
        .with_context(|| format!("invalid discovery file {}", path.display()))
}

pub(super) fn load(path: &Path, fresh: impl FnOnce() -> Disk) -> Result<Disk> {
    let pending = path.with_file_name("initializing.json");
    if !path.try_exists()? {
        if !pending.try_exists()? {
            // Missing identity beside an existing peer generation needs restoration.
            if let Some(dir) = path.parent()
                && dir.try_exists()?
            {
                for entry in fs::read_dir(dir)? {
                    ensure!(
                        !entry?.file_name().to_string_lossy().starts_with("peers-"),
                        "identity file missing beside saved peers"
                    );
                }
            }
            let first = IdentityFile {
                version: 1,
                owner: fresh().owner,
            };
            atomic_create_file_mode(&pending, &serde_json::to_vec(&first)?, 0o600)?;
        }
        let initial: IdentityFile = read(&pending, 64 * 1024)?;
        ensure!(
            initial.version == 1 && initial.owner.revision == 1,
            "invalid pending identity"
        );
        atomic_create_file_mode(&peer_file(path, 1), br#"{"peers":{},"retired":{}}"#, 0o600)?;
        atomic_create_file_mode(path, &serde_json::to_vec(&initial)?, 0o600)?;
    }
    let mut disk = read_committed(path)?;
    if disk.prune_peers(super::now()) {
        save(path, disk.owner.revision, &disk)?;
    }
    // A crash after activation may leave a copy of the initial private key.
    if pending.try_exists()? {
        fs::remove_file(pending)?;
    }
    Ok(disk)
}

pub(super) fn read_owner(path: &Path) -> Result<Local> {
    let identity: IdentityFile = read(path, 64 * 1024)?;
    let owner = identity.owner;
    ensure!(
        identity.version == 1 && protocol::valid_revision(owner.revision),
        "unsupported federation identity"
    );
    Ok(owner)
}

pub(super) fn read_committed(path: &Path) -> Result<Disk> {
    let owner = read_owner(path)?;
    let Records { peers, retired }: Records<BTreeMap<String, Peer>, BTreeMap<String, RetiredPin>> =
        read(&peer_file(path, owner.revision), 2 * 1024 * 1024)?;
    ensure!(
        retired.len() <= MAX_RETIRED
            && retired.iter().all(|(o, p)| {
                super::transport::origin(o).ok().as_ref() == Some(o)
                    && !peers.contains_key(o)
                    && protocol::valid_key(&p.public_key)
                    && (p.revision == 0 || protocol::valid_revision(p.revision))
            }),
        "invalid retired identity pins"
    );
    ensure!(
        peers.len() <= MAX_PEERS
            && peers.iter().all(|(o, p)| {
                super::transport::origin(o).ok().as_ref() == Some(o)
                    && [&p.public_key, &p.conflicting_key]
                        .into_iter()
                        .flatten()
                        .all(|k| protocol::valid_key(k))
            }),
        "invalid saved peer identities"
    );
    Ok(Disk {
        owner,
        peers,
        retired,
    })
}

pub(super) fn save(path: &Path, previous_revision: u64, next: &Disk) -> Result<()> {
    let revision = next.owner.revision;
    ensure!(
        protocol::valid_revision(revision),
        "discovery revision exhausted"
    );
    atomic_replace_file_mode(
        &peer_file(path, revision),
        &serde_json::to_vec(&Records {
            peers: &next.peers,
            retired: &next.retired,
        })?,
        0o600,
    )?;
    if revision != previous_revision {
        let identity = IdentityFile {
            version: 1,
            owner: next.owner.clone(),
        };
        atomic_replace_file_mode(path, &serde_json::to_vec(&identity)?, 0o600)?;
        if let Err(error) = fs::remove_file(peer_file(path, previous_revision)) {
            tracing::warn!(%error, "could not retire previous discovery cache generation");
        }
    }
    Ok(())
}
