use super::worker::{Observation, add_candidate, apply};
use super::*;

const TIME: i64 = 1_800_000_000;
const CHALLENGE: &str = "47a26be87128418cabc9eb2e94263076";

fn node(host: &str) -> Arc<Federation> {
    let mut config = Config::from_env();
    config.tunnel_domain = host.into();
    config.use_localhost = false;
    let f = Federation::for_tests(&config);
    f.dns_valid_until.store(TIME + 600, Ordering::Relaxed);
    f
}

fn proof(f: &Federation, time: i64) -> Proof {
    let d = f.disk.read().unwrap();
    Proof::issue(
        &d.owner,
        &f.origin,
        f.name(&d.owner),
        true,
        CHALLENGE.into(),
        time,
    )
}

fn verify(receiver: &Federation, remote: &Federation, source: &str, time: i64) {
    assert_eq!(
        remote.mode(&remote.disk.read().unwrap().owner),
        Mode::Public
    );
    let reply = proof(remote, time);
    reply.check(&remote.origin, CHALLENGE, time).unwrap();
    let mut d = receiver.disk.write().unwrap();
    add_candidate(&mut d, &remote.origin, source, &receiver.origin, time);
    apply(&mut d, &remote.origin, Observation::Signed(reply), time);
}

#[test]
fn referral_requires_direct_confirmation_and_cannot_extend_reachability() {
    let a = node("sgptokenswitch.cc");
    let b = node("ustokenswitch.cc");
    let c = node("community.example.org");
    verify(&a, &c, "announce", TIME);
    let referrals = a.exchange(&a.disk.read().unwrap(), TIME);
    assert_eq!(referrals.origins, vec![c.origin.clone()]);
    let mut d = b.disk.write().unwrap();
    assert!(add_candidate(&mut d, &c.origin, &a.origin, &b.origin, TIME));
    assert!(!d.peers[&c.origin].active(&c.origin, TIME));
    drop(d);
    verify(&b, &c, &a.origin, TIME);
    let first = b.directory(TIME, true);
    assert_eq!(
        first
            .regions
            .iter()
            .filter(|r| !r.is_self && !r.official)
            .count(),
        1
    );
    let mut d = b.disk.write().unwrap();
    assert!(!add_candidate(
        &mut d,
        &c.origin,
        &a.origin,
        &b.origin,
        TIME + TTL - 1
    ));
    assert!(!d.peers[&c.origin].active(&c.origin, TIME + TTL));
    for n in 1..=3 {
        apply(
            &mut d,
            &c.origin,
            Observation::Unavailable("connection"),
            TIME + n * 60,
        );
        assert_eq!(d.peers[&c.origin].active(&c.origin, TIME + n * 60), n < 3);
    }
    drop(d);
    verify(&b, &c, &a.origin, TIME + 190);
    assert!(b.disk.read().unwrap().peers[&c.origin].active(&c.origin, TIME + 190));
}

#[test]
fn withdrawn_identity_rejects_replays_and_unsigned_downgrade() {
    let a = node("sgptokenswitch.cc");
    let b = node("ustokenswitch.cc");
    verify(&a, &b, "seed", TIME);
    let stale = proof(&b, TIME);
    let exit = Withdrawal::issue(&b.origin, &b.disk.read().unwrap().owner.key(), 2, TIME);
    let mut d = a.disk.write().unwrap();
    assert!(d.accept_exit(&exit, TIME));
    assert!(!d.accept_exit(&exit, TIME + 1));
    apply(&mut d, &b.origin, Observation::Signed(stale), TIME + 2);
    apply(&mut d, &b.origin, Observation::LegacySeed, TIME + 3);
    assert!(!d.peers[&b.origin].active(&b.origin, TIME + 3));
    assert_eq!(a.exchange(&d, TIME + 4).withdrawals.len(), 1);
    assert!(
        a.exchange(&d, TIME + protocol::EXIT_TTL + 1)
            .withdrawals
            .is_empty()
    );
    drop(d);
    b.disk.write().unwrap().owner.revision = 3;
    verify(&a, &b, "seed", TIME + 4);
    assert!(a.disk.read().unwrap().peers[&b.origin].active(&b.origin, TIME + 4));
}

#[test]
fn challenge_binds_ready_origin_and_key_rotation() {
    let a = node("sgptokenswitch.cc");
    let b = node("ustokenswitch.cc");
    verify(&a, &b, "seed", TIME);
    let mut signed = proof(&b, TIME);
    assert!(signed.check(&a.origin, CHALLENGE, TIME).is_err());
    assert!(
        signed
            .check(&b.origin, "32aacfeb0fe24e01be39a96722bff082", TIME)
            .is_err()
    );
    signed.ready = false;
    assert!(signed.check(&b.origin, CHALLENGE, TIME).is_err());
    let mut d = b.disk.write().unwrap();
    let old = d.owner.key();
    let new = SigningKey::generate(&mut OsRng);
    d.owner.secret = new.to_bytes();
    d.owner.revision += 1;
    drop(d);
    verify(&a, &b, "seed", TIME + 1);
    assert!(
        a.disk.read().unwrap().peers[&b.origin]
            .conflicting_key
            .is_some()
    );
    assert!(!a.disk.read().unwrap().peers[&b.origin].active(&b.origin, TIME + 1));
    b.disk
        .write()
        .unwrap()
        .owner
        .rotations
        .push(Rotation::issue(&b.origin, &old, &new, 2));
    verify(&a, &b, "seed", TIME + 2);
    assert!(a.disk.read().unwrap().peers[&b.origin].active(&b.origin, TIME + 2));
}

#[test]
fn only_seeds_bootstrap_and_official_labels_follow_verified_membership() {
    let a = node("community.example.org");
    assert_eq!(
        SEEDS,
        ["https://sgptokenswitch.cc", "https://ustokenswitch.cc"]
    );
    let mut d = a.disk.write().unwrap();
    worker::prepare(&mut d, &a.origin, BTreeMap::new(), TIME);
    assert_eq!(
        d.peers.keys().map(String::as_str).collect::<Vec<_>>(),
        SEEDS
    );
    for seed in SEEDS {
        apply(&mut d, seed, Observation::LegacySeed, TIME);
    }
    assert!(a.exchange(&d, TIME).origins.is_empty());
    let japan = node("jptokenswitch.cc");
    add_candidate(&mut d, &japan.origin, "announce", &a.origin, TIME);
    apply(&mut d, &japan.origin, Observation::LegacySeed, TIME);
    assert!(!d.peers[&japan.origin].active(&japan.origin, TIME));
    drop(d);
    verify(&a, &japan, "announce", TIME + 1);
    assert_eq!(
        a.exchange(&a.disk.read().unwrap(), TIME + 1)
            .origins
            .as_slice(),
        std::slice::from_ref(&japan.origin)
    );
    for host in ["freetokenswitch.cc", "hktokenswitch.cc"] {
        verify(&a, &node(host), &japan.origin, TIME + 2);
    }
    let community = node("another.example.org");
    verify(&a, &community, "announce", TIME + 2);
    let legacy = api::legacy_region_items(a.directory(TIME + 2, true));
    assert_eq!(legacy.len(), 6); // five observed official sites plus this Router
    assert_eq!(
        legacy[0],
        serde_json::json!({"name":"free", "url":"freetokenswitch.cc"})
    );
    assert_eq!(legacy[5]["url"], "community.example.org");
    let ordered: Vec<_> = a
        .directory(TIME + 2, true)
        .regions
        .into_iter()
        .filter(|r| r.official)
        .map(|r| r.name)
        .collect();
    assert_eq!(ordered, ["free", "japan", "singapore", "hongkong", "usa"]);
    let mut d = a.disk.write().unwrap();
    d.owner
        .settings
        .extra_seeds
        .push("https://hktokenswitch.cc".into());
    worker::prepare(&mut d, &a.origin, BTreeMap::new(), TIME + 2 + RETAIN);
    assert!(!d.peers.contains_key(&japan.origin));
    assert!(d.retired.contains_key(&japan.origin));
    assert!(d.peers.contains_key("https://hktokenswitch.cc"));
    assert!(SEEDS.iter().all(|seed| d.peers.contains_key(*seed)));
}

#[test]
fn opening_old_cache_retires_static_origins_and_preserves_identity_evidence() {
    let mut config = Config::from_env();
    config.tunnel_domain = "community.example.org".into();
    config.use_localhost = false;
    config.data_dir = std::env::temp_dir().join(format!("ts-federation-{}", uuid::Uuid::new_v4()));
    let original = Federation::open(&config);
    let time = now();
    let japan = node("jptokenswitch.cc");
    let free = "https://freetokenswitch.cc";
    let hk = "https://hktokenswitch.cc";
    let extra = "https://operator.example.org";
    let mut old = original.disk.read().unwrap().clone();
    let previous_revision = old.owner.revision;
    old.owner.settings.extra_seeds.push(extra.into());
    old.owner.revision += 1;
    let mut unpinned = Peer::new("legacy", time);
    unpinned.ready = true;
    unpinned.last_verified = time;
    old.peers.insert(free.into(), unpinned.clone());
    old.peers.insert(extra.into(), unpinned.clone());
    let conflicting_key = protocol::public_key(&SigningKey::generate(&mut OsRng));
    unpinned.conflicting_key = Some(conflicting_key.clone());
    old.peers.insert(hk.into(), unpinned);
    old.peers
        .insert(japan.origin.clone(), Peer::new("legacy", time));
    apply(
        &mut old,
        &japan.origin,
        Observation::Signed(proof(&japan, time)),
        time,
    );
    let exit = Withdrawal::issue(
        &japan.origin,
        &japan.disk.read().unwrap().owner.key(),
        2,
        time,
    );
    assert!(old.accept_exit(&exit, time));
    storage::save(&original.path, previous_revision, &old).unwrap();
    let identity = std::fs::read(&original.path).unwrap();
    drop(original);

    let restored = Federation::open(&config);
    assert!(restored.load_error.is_none());
    assert_eq!(std::fs::read(&restored.path).unwrap(), identity);
    assert_eq!(restored.directory(time, true).regions.len(), 1);
    let saved = storage::read_committed(&restored.path).unwrap();
    assert_eq!(saved.peers[extra].source, "operator");
    assert!(saved.peers[extra].probe_due(time));
    assert!(!saved.peers[extra].active(extra, time));
    assert!(!saved.peers.contains_key(free));
    assert!(!saved.peers.contains_key(&japan.origin));
    assert_eq!(saved.retired[&japan.origin].public_key, exit.public_key);
    assert_eq!(
        saved.retired[&japan.origin]
            .withdrawal
            .as_ref()
            .unwrap()
            .revision,
        2
    );
    assert_eq!(
        saved.peers[hk].conflicting_key.as_ref(),
        Some(&conflicting_key)
    );
    assert!(!saved.peers[hk].probe_due(time + RETAIN));

    let mut d = restored.disk.write().unwrap();
    add_candidate(&mut d, hk, "announce", &restored.origin, time);
    assert!(d.peers[hk].probe_due(time));
    assert_eq!(d.peers[hk].conflicting_key.as_ref(), Some(&conflicting_key));
    drop(d);
    verify(&restored, &japan, "announce", time);
    assert!(!restored.disk.read().unwrap().peers[&japan.origin].active(&japan.origin, time));
    japan.disk.write().unwrap().owner.revision = 3;
    verify(&restored, &japan, "announce", time + 1);
    assert!(restored.disk.read().unwrap().peers[&japan.origin].active(&japan.origin, time + 1));
    std::fs::remove_dir_all(config.data_dir).unwrap();
}

#[test]
fn default_publication_requires_public_dns_and_service_readiness() {
    let mut config = Config::from_env();
    config.tunnel_domain = "community.example.org".into();
    config.use_localhost = false;
    let f = Federation::for_tests(&config);
    assert_eq!(f.disk.read().unwrap().owner.settings.mode, Mode::Public);
    assert!(!f.directory(TIME, true).regions[0].listed);
    f.dns_valid_until.store(TIME + 600, Ordering::Relaxed);
    assert!(!f.directory(TIME, false).regions[0].listed);
    assert!(f.directory(TIME, true).regions[0].listed);

    for (host, localhost) in [("router.internal", false), ("community.example.org", true)] {
        config.tunnel_domain = host.into();
        config.use_localhost = localhost;
        let local = Federation::for_tests(&config);
        assert_eq!(local.disk.read().unwrap().owner.settings.mode, Mode::Off);
    }
}

#[test]
fn egress_requires_a_public_https_domain_and_only_public_addresses() {
    for bad in [
        "http://public.org",
        "https://127.0.0.1",
        "https://[::1]",
        "https://foo.local",
        "https://public.org:1234",
        "https://public.org/account",
        "https://name@public.org",
        "https://public.org?u=x",
    ] {
        assert!(transport::origin(bad).is_err(), "{bad}");
    }
    assert_eq!(
        transport::origin("https://EXAMPLE.org:443/").unwrap(),
        "https://example.org"
    );
    for bad in [
        "10.0.1.1",
        "100.64.0.1",
        "169.254.1.1",
        "0.0.0.0",
        "::ffff:127.0.0.1",
        "fd00::1",
        "fe80::1",
        "2002::1",
        "2001:db8::1",
    ] {
        assert!(!transport::public_ip(bad.parse().unwrap()), "{bad}");
    }
    for valid in ["1.1.1.1", "2606:4700:4700::1111"] {
        assert!(transport::public_ip(valid.parse().unwrap()));
    }
}

#[tokio::test]
async fn persisted_identity_and_freshness_survive_restart() {
    let mut config = Config::from_env();
    config.tunnel_domain = "sgptokenswitch.cc".into();
    config.use_localhost = false;
    config.data_dir = std::env::temp_dir().join(format!("ts-federation-{}", uuid::Uuid::new_v4()));
    let a = Federation::open(&config);
    let id = a.directory(TIME, true).regions[0].peer_id.clone();
    let identity_file = std::fs::read(&a.path).unwrap();
    let b = node("ustokenswitch.cc");
    let signed = proof(&b, TIME);
    a.change(move |d| {
        add_candidate(d, SEEDS[1], "seed", SEEDS[0], TIME);
        apply(d, SEEDS[1], Observation::Signed(signed), TIME);
        Ok(true)
    })
    .await
    .unwrap();
    assert_eq!(std::fs::read(&a.path).unwrap(), identity_file);
    a.change(|d| {
        d.owner.settings.name = "Singapore".into();
        d.owner.settings.mode = Mode::Browse;
        d.owner.revision += 1;
        Ok(true)
    })
    .await
    .unwrap();
    drop(a);
    let restored = Federation::open(&config);
    assert_eq!(restored.local_name(), "Singapore");
    assert_eq!(
        restored.disk.read().unwrap().owner.settings.mode,
        Mode::Browse
    );
    assert_eq!(restored.directory(TIME + TTL, true).regions.len(), 1);
    assert_eq!(restored.directory(TIME + TTL, true).regions[0].peer_id, id);
    assert!(
        restored.disk.read().unwrap().peers[SEEDS[1]]
            .public_key
            .is_some()
    );
    std::fs::write(&restored.path, b"{broken").unwrap();
    assert!(Federation::open(&config).load_error.is_some());
    assert_eq!(std::fs::read(&restored.path).unwrap(), b"{broken");
    std::fs::remove_dir_all(config.data_dir).unwrap();
}

#[test]
fn clearing_old_observations_preserves_verification_on_rejoin() {
    let a = node("sgptokenswitch.cc");
    let c = node("node.example.org");
    verify(&a, &c, "announce", TIME);
    let mut d = a.disk.write().unwrap();
    worker::prepare(&mut d, &a.origin, BTreeMap::new(), TIME + RETAIN + 1);
    assert!(!d.peers.contains_key(&c.origin));
    assert!(d.retired.contains_key(&c.origin));
    let late = TIME + RETAIN + 1;
    let exit = Withdrawal::issue(&c.origin, &c.disk.read().unwrap().owner.key(), 2, late);
    assert!(d.accept_exit(&exit, late));
    assert_eq!(a.exchange(&d, late).withdrawals.len(), 1);
    drop(d);
    verify(&a, &c, "announce", late + 1);
    assert!(!a.disk.read().unwrap().peers[&c.origin].active(&c.origin, late + 1));
    c.disk.write().unwrap().owner.secret = SigningKey::generate(&mut OsRng).to_bytes();
    verify(&a, &c, "announce", late + 2);
    let d = a.disk.read().unwrap();
    assert!(d.peers[&c.origin].conflicting_key.is_some());
    assert!(!d.peers[&c.origin].active(&c.origin, late + 2));
}

#[test]
fn interrupted_initialization_reuses_the_same_key_and_requires_committed_files() {
    let mut config = Config::from_env();
    config.tunnel_domain = "node.example.org".into();
    config.use_localhost = false;
    config.data_dir = std::env::temp_dir().join(format!("ts-federation-{}", uuid::Uuid::new_v4()));
    let first = Federation::open(&config);
    let identity = std::fs::read(&first.path).unwrap();
    let pending = first.path.with_file_name("initializing.json");
    std::fs::rename(&first.path, &pending).unwrap();
    let recovered = Federation::open(&config);
    assert!(recovered.load_error.is_none());
    assert_eq!(std::fs::read(&first.path).unwrap(), identity);
    assert!(!pending.exists());
    std::fs::remove_file(&first.path).unwrap();
    assert!(Federation::open(&config).load_error.is_some());
    assert!(!first.path.exists());
    std::fs::write(&first.path, &identity).unwrap();
    std::fs::remove_file(first.path.with_file_name("peers-1.json")).unwrap();
    assert!(Federation::open(&config).load_error.is_some());
    assert_eq!(std::fs::read(&first.path).unwrap(), identity);
    std::fs::remove_dir_all(config.data_dir).unwrap();
}
