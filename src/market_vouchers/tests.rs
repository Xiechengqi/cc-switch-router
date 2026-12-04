use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signer, SigningKey};

const AT: &str = "2026-11-29T23:55:00Z";
const MIDNIGHT: &str = "2026-11-30T00:05:00Z";

fn actor(c: &Connection, user: &str) -> AuthSession {
    let mut a = crate::market_finance_auth::test_session(c, user);
    let proof = id();
    let key = SigningKey::from_bytes(&[31; 32]);
    let signature = STANDARD.encode(key.sign(proof.as_bytes()).to_bytes());
    c.execute("INSERT INTO market_financial_request_proofs(id,user_id,session_id,device_id,nonce,binding,canonical,signature,public_key,created_at,expires_at) VALUES(?1,?2,?3,?4,?1,?5,?1,?6,?7,?8,'2100-01-01T00:00:00Z')",
        params![proof,user,a.session_id,a.auth_source_id,digest(&proof),signature,STANDARD.encode(key.verifying_key().as_bytes()),AT]).unwrap();
    a.financial_proof_id = Some(proof);
    a
}
fn fixture(minor: i64) -> (Connection, AuthSession, AuthSession) {
    let c = crate::test_support::database().unwrap();
    let seller = actor(&c, "issuer");
    let buyer = actor(&c, "buyer");
    crate::market_wallet::credit_verified_topup_tx(
        &c,
        &seller.user_id,
        "opening-balance",
        minor,
        "topup",
        AT,
    )
    .unwrap();
    (c, seller, buyer)
}
fn transaction<T>(
    c: &Connection,
    f: impl FnOnce(&Connection) -> Result<T, AppError>,
) -> Result<T, AppError> {
    let tx = c
        .transaction_with_behavior(crate::db::TransactionBehavior::Immediate)
        .unwrap();
    let value = f(&tx)?;
    tx.commit().unwrap();
    Ok(value)
}
fn balance(c: &Connection, a: &AuthSession) -> i64 {
    wallet_snapshot_tx(c, &a.user_id).unwrap().available_units
}
fn view(
    c: &Connection,
    a: &AuthSession,
    name: &str,
    id: &str,
    time: &str,
) -> Result<Value, AppError> {
    let query = serde_json::from_value(json!({"view":name,"id":id})).unwrap();
    read::get(c, a, &query, false, &Default::default(), time)
}
/// The caller's cards one by one; `state` "" is what they hold now.
fn own_cards(c: &Connection, a: &AuthSession, state: &str, face: i64) -> Value {
    let query = serde_json::from_value(json!({"view":"cards","state":state,"face":face})).unwrap();
    read::get(c, a, &query, false, &Default::default(), AT).unwrap()
}
/// One key ring for the whole test binary, so tags and seals agree.
fn vault() -> &'static Vault {
    static VAULT: std::sync::LazyLock<Vault> = std::sync::LazyLock::new(Vault::for_test);
    &VAULT
}
fn issue(c: &Connection, a: &AuthSession, face: i64) -> String {
    let batch = transaction(c, |tx| cards::issue(tx, vault(), a, face, 1, AT)).unwrap();
    c.query_row(
        "SELECT id FROM market_voucher_cards WHERE batch_id=?1",
        params![batch["id"].as_str().unwrap()],
        |r| r.get(0),
    )
    .unwrap()
}
fn payment(currency: &str) -> Payment {
    Payment {
        currency: currency.into(),
        method: "Bank".into(),
        instructions: "Reference account A".into(),
        qr: None,
    }
}
fn payment_version(c: &Connection, a: &AuthSession) -> i64 {
    c.query_row(
        "SELECT COALESCE(MAX(version),0) FROM market_voucher_seller_payment WHERE seller=?1",
        params![a.user_id],
        |r| r.get(0),
    )
    .unwrap()
}
/// Saves the seller's payment setup, checked as the HTTP handler checks it.
fn save_payment(
    c: &Connection,
    a: &AuthSession,
    version: i64,
    payment: &Payment,
) -> Result<Value, AppError> {
    listings::save_payment(c, a, version, &payment.validated()?, AT)
}
/// Lists one card at half its face value, creating the seller's USD payment
/// setup first.
fn listing(c: &Connection, a: &AuthSession, card: &str) -> String {
    if payment_version(c, a) == 0 {
        save_payment(c, a, 0, &payment("USD")).unwrap();
    }
    listings::list_cards(c, vault(), a, &[card.into()], 5_000, AT).unwrap()["id"]
        .as_str()
        .unwrap()
        .into()
}
/// Shows the codes of unused cards, as one flip or an export does.
fn reveal(
    c: &Connection,
    a: &AuthSession,
    ids: &[String],
    time: &str,
) -> Result<Vec<String>, AppError> {
    let shown = transaction(c, |tx| cards::reveal(tx, vault(), a, ids, time))?;
    Ok(shown["codes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["code"].as_str().unwrap().to_owned())
        .collect())
}
fn redeem_code(c: &Connection, a: &AuthSession, code: &str, time: &str) -> Result<Value, AppError> {
    transaction(c, |tx| {
        cards::redeem_code(tx, vault(), a, code, "192.0.2.9", time)
    })
}
fn redeem_own(c: &Connection, a: &AuthSession, card: &str, time: &str) -> Result<Value, AppError> {
    transaction(c, |tx| cards::redeem_cards(tx, a, &[card.into()], time))
}
fn state(c: &Connection, card: &str) -> String {
    c.query_row(
        "SELECT state FROM market_voucher_cards WHERE id=?1",
        params![card],
        |r| r.get(0),
    )
    .unwrap()
}
/// The unit price a buyer sees on the listing now.
fn unit(c: &Connection, listing: &str) -> i64 {
    let (face, currency, bps): (i64, String, i64) = c
        .query_row(
            "SELECT face_minor,currency,multiplier_bps FROM market_voucher_listings WHERE id=?1",
            params![listing],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    Pricing::load(c, AT)
        .unwrap()
        .unit(face, &currency, bps)
        .unwrap()
}
fn buy(c: &Connection, a: &AuthSession, listing: &str) -> String {
    let price = unit(c, listing);
    transaction(c, |tx| {
        orders::buy(tx, a, listing, 1, 1, price, "192.0.2.7", AT)
    })
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .into()
}

#[test]
fn exactly_one_dollar_and_all_fixed_faces_are_fully_funded() {
    for face in FACES {
        let (c, seller, _) = fixture(face);
        assert!(cards::issue(&c, vault(), &seller, 200, 1, AT).is_err());
        assert!(cards::issue(&c, vault(), &seller, face, 2, AT).is_err());
        let card = issue(&c, &seller, face);
        assert_eq!(balance(&c, &seller), 0);
        assert!(!audit::card_broken(&c, &card).unwrap());
        redeem_own(&c, &seller, &card, AT).unwrap();
        assert!(redeem_own(&c, &seller, &card, AT).is_err());
        assert_eq!(balance(&c, &seller), units_from_minor(face).unwrap());
        assert_eq!(audit::audit_tx(&c, AT).unwrap(), 0);
    }
}
#[test]
fn issuance_leaves_reserved_and_due_service_funds_in_the_wallet() {
    let (c, seller, _) = fixture(400);
    crate::market_wallet::reserve_wallet_tx(
        &c,
        &seller.user_id,
        "service",
        "reserved",
        "rental",
        units_from_minor(100).unwrap(),
        None,
        AT,
    )
    .unwrap();
    c.execute(
        "INSERT INTO market_platform_contracts(
            id, product_kind, product_ref, trial_scope_ref, quote_id, request_fingerprint,
            buyer_user_id, provider_user_id, offer_revision, billing_model, cycle_price_minor,
            renewal_policy, status, created_at, updated_at, last_evaluated_at)
         VALUES ('due','share','due','due','service-quote','fp',?1,'provider',1,'calendar_month',
                 200,'manual','trialing',?2,?2,?2)",
        params![seller.user_id, AT],
    )
    .unwrap();
    assert_eq!(
        mintable(&c, &seller.user_id, AT).unwrap(),
        units_from_minor(100).unwrap()
    );
    assert!(transaction(&c, |tx| cards::issue(tx, vault(), &seller, 100, 2, AT)).is_err());
    issue(&c, &seller, 100);
    assert_eq!(mintable(&c, &seller.user_id, AT).unwrap(), 0);
    let wallet = wallet_snapshot_tx(&c, &seller.user_id).unwrap();
    assert_eq!(wallet.held_units, units_from_minor(100).unwrap());
    assert_eq!(wallet.available_units, units_from_minor(200).unwrap());
}

#[test]
fn discounted_sale_reserves_across_midnight_and_credits_only_on_redemption() {
    let (c, seller, buyer) = fixture(1000);
    let card = issue(&c, &seller, 1000);
    let item = listing(&c, &seller, &card);
    let price = unit(&c, &item);
    assert!(
        transaction(&c, |tx| orders::buy(
            tx,
            &buyer,
            &item,
            1,
            2,
            price,
            "192.0.2.7",
            AT
        ))
        .is_err()
    );
    let oid = buy(&c, &buyer, &item);
    let stranger = actor(&c, "stranger");
    assert!(view(&c, &stranger, "order", &oid, AT).is_err());
    assert!(
        !view(&c, &stranger, "listings", "", AT)
            .unwrap()
            .to_string()
            .contains("Reference account A")
    );
    // A card reserved by an order neither moves price tiers nor shows a code.
    assert!(listings::reprice_cards(&c, &seller, std::slice::from_ref(&card), 15_000, AT).is_err());
    let detail = view(&c, &buyer, "order", &oid, AT).unwrap();
    assert_eq!(detail["priceMinor"], 500);
    assert_eq!(detail["multiplierBps"], 5_000);
    assert_eq!(detail["faceMinor"], 1000);
    assert_eq!(
        outgoing_units_tx(&c, &seller.user_id, MIDNIGHT).unwrap(),
        units_from_minor(1000).unwrap()
    );
    assert!(reveal(&c, &seller, std::slice::from_ref(&card), MIDNIGHT).is_err());
    orders::act(&c, &buyer, &oid, 1, orders::Operation::Paid, None, MIDNIGHT).unwrap();
    orders::expire_orders(&c, "2026-12-02T00:00:00Z").unwrap();
    assert_eq!(
        view(&c, &buyer, "order", &oid, MIDNIGHT).unwrap()["state"],
        "disputed"
    );
    assert!(
        orders::resolve(
            &c,
            &seller,
            &oid,
            3,
            orders::Decision::Return,
            "own order",
            MIDNIGHT
        )
        .is_err()
    );
    orders::resolve(
        &c,
        &stranger,
        &oid,
        3,
        orders::Decision::Deliver,
        "Payment verified against bank record",
        "2026-12-02T00:01:00Z",
    )
    .unwrap();
    assert_eq!(balance(&c, &buyer), 0);
    assert!(redeem_own(&c, &seller, &card, MIDNIGHT).is_err());
    redeem_own(&c, &buyer, &card, "2026-12-02T00:02:00Z").unwrap();
    assert_eq!(balance(&c, &buyer), units_from_minor(1000).unwrap());
    assert_eq!(audit::audit_tx(&c, "2026-12-02T00:02:00Z").unwrap(), 0);
}
#[test]
fn a_shown_code_redeems_for_anyone_and_a_replay_never_repeats_it() {
    let (c, seller, buyer) = fixture(100);
    let card = issue(&c, &seller, 100);
    let command = Action::RevealCodes {
        card_ids: vec![card.clone()],
    };
    let key = "flip-card-intent";
    let show = || {
        transaction(&c, |tx| {
            http::apply_once(tx, &seller, key, "user", &command, AT, |tx, t| {
                cards::reveal(tx, vault(), &seller, std::slice::from_ref(&card), t)
            })
        })
    };
    let shown = show().unwrap();
    let rid = shown["id"].as_str().unwrap();
    let code = shown["codes"][0]["code"].as_str().unwrap().to_owned();
    assert!(cards::is_code(&code));
    assert_eq!(shown["codes"][0]["cardId"], json!(card));
    assert_eq!(shown["codes"][0]["faceMinor"], json!(100));
    // The database keeps no plaintext.
    let stored: String = c
        .query_row(
            "SELECT code_lookup||code_cipher FROM market_voucher_cards WHERE id=?1",
            params![card],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!stored.contains(&code));
    let receipt = json!({"id":rid,"replayed":true});
    assert_eq!(show().unwrap(), receipt);
    assert_eq!(view(&c, &seller, "receipt", key, AT).unwrap(), receipt);
    assert!(view(&c, &buyer, "receipt", key, AT).is_err());
    assert!(
        transaction(&c, |tx| http::apply_once(
            tx,
            &seller,
            key,
            "user",
            &Action::Issue {
                face_minor: 100,
                quantity: 1,
                list_multiplier_bps: None,
            },
            AT,
            |_, _| panic!("must detect a changed intent")
        ))
        .is_err()
    );
    // Viewing the code uses the holder's outflow budget once; flipping the
    // card again shows the same code.
    assert_eq!(
        outgoing_units_tx(&c, &seller.user_id, AT).unwrap(),
        units_from_minor(100).unwrap()
    );
    assert_eq!(
        reveal(&c, &seller, std::slice::from_ref(&card), AT).unwrap(),
        vec![code.clone()]
    );
    assert_eq!(
        outgoing_units_tx(&c, &seller.user_id, AT).unwrap(),
        units_from_minor(100).unwrap()
    );
    assert!(reveal(&c, &buyer, std::slice::from_ref(&card), AT).is_err());
    // Codes are case-sensitive.
    let swapped: String = code
        .chars()
        .map(|ch| {
            if ch.is_ascii_lowercase() {
                ch.to_ascii_uppercase()
            } else {
                ch.to_ascii_lowercase()
            }
        })
        .collect();
    if swapped != code {
        assert!(matches!(
            redeem_code(&c, &buyer, &swapped, AT),
            Err(AppError::NotFound(_))
        ));
    }
    let redeem = || {
        transaction(&c, |tx| {
            http::apply_once(
                tx,
                &buyer,
                "redeem-intent",
                "user",
                &Action::RedeemCode { code: code.clone() },
                AT,
                |conn, t| cards::redeem_code(conn, vault(), &buyer, &code, "192.0.2.9", t),
            )
        })
    };
    assert_eq!(redeem().unwrap(), json!({"id":card, "creditedMinor":100}));
    let credited = json!({"id":card, "creditedMinor":100, "replayed":true});
    assert_eq!(redeem().unwrap(), credited);
    assert_eq!(
        view(&c, &buyer, "receipt", "redeem-intent", AT).unwrap(),
        credited
    );
    assert_eq!(
        redeem_code(&c, &seller, &code, AT).unwrap_err().code(),
        Some("VOUCHER_ALREADY_REDEEMED")
    );
    assert_eq!(balance(&c, &buyer), units_from_minor(100).unwrap());
    // The value left the holder once, now as a redemption by another account.
    assert_eq!(
        outgoing_units_tx(&c, &seller.user_id, AT).unwrap(),
        units_from_minor(100).unwrap()
    );
    // The holder is told, and still sees the card in their history.
    let told: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM market_notification_outbox WHERE recipient_user_id=?1 AND event_kind='voucher_card_redeemed' AND object_id=?2",
            params![seller.user_id, card],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(told, 1);
    let history = own_cards(&c, &seller, "redeemed", 0);
    assert_eq!(history["items"][0]["redeemedByOther"], json!(true));
    // "spent" lists redeemed and exported cards together, and nothing in hand.
    let spent = own_cards(&c, &seller, "spent", 0);
    assert_eq!(spent["items"][0]["id"], json!(card));
    assert!(
        own_cards(&c, &seller, "", 0)["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["id"] != json!(card))
    );
    assert_eq!(audit::audit_tx(&c, AT).unwrap(), 0);
}
#[test]
fn listing_replaces_a_seen_code_and_hides_codes_until_delivery() {
    let (c, seller, buyer) = fixture(1100);
    let ten = issue(&c, &seller, 1000);
    let one = issue(&c, &seller, 100);
    let codes = reveal(&c, &seller, &[ten.clone(), one.clone()], AT).unwrap();
    assert_eq!(codes.len(), 2);
    assert_eq!(
        outgoing_units_tx(&c, &seller.user_id, AT).unwrap(),
        units_from_minor(1100).unwrap()
    );
    let item = listing(&c, &seller, &ten);
    // The code seen before listing stops working, nobody can view the new
    // one, and the outflow it used is released.
    assert!(matches!(
        redeem_code(&c, &buyer, &codes[0], AT),
        Err(AppError::NotFound(_))
    ));
    assert!(reveal(&c, &seller, std::slice::from_ref(&ten), AT).is_err());
    assert_eq!(
        outgoing_units_tx(&c, &seller.user_id, AT).unwrap(),
        units_from_minor(100).unwrap()
    );
    // The unused card still redeems with its code.
    let result = redeem_code(&c, &buyer, &codes[1], AT).unwrap();
    assert_eq!(result["id"], json!(one));
    // The buyer receives the listed card and may view its new code.
    let oid = buy(&c, &buyer, &item);
    orders::act(&c, &buyer, &oid, 1, orders::Operation::Paid, None, AT).unwrap();
    orders::act(&c, &seller, &oid, 2, orders::Operation::Deliver, None, AT).unwrap();
    assert_eq!(state(&c, &ten), "held");
    let delivered = reveal(&c, &buyer, std::slice::from_ref(&ten), AT).unwrap();
    assert_ne!(delivered[0], codes[0]);
    assert!(reveal(&c, &seller, std::slice::from_ref(&ten), AT).is_err());
    let mine = own_cards(&c, &buyer, "", 0);
    assert_eq!(mine["items"][0]["sourceOrderId"], json!(oid));
    assert_eq!(audit::audit_tx(&c, AT).unwrap(), 0);
}
#[test]
fn wrong_codes_are_limited_per_account_and_address() {
    let (c, seller, buyer) = fixture(100);
    let card = issue(&c, &seller, 100);
    let code = reveal(&c, &seller, std::slice::from_ref(&card), AT)
        .unwrap()
        .remove(0);
    assert!(matches!(
        redeem_code(&c, &buyer, "VC-0000", AT),
        Err(AppError::NotFound(_))
    ));
    for _ in 0..cards::REDEEM_FAILURES_PER_HOUR {
        cards::record_failure(&c, &buyer.user_id, "198.51.100.1", AT).unwrap();
    }
    assert!(matches!(
        redeem_code(&c, &buyer, &code, AT),
        Err(AppError::TooManyRequests(_))
    ));
    // An hour later the attempts no longer count, and a day later they go.
    let later = "2026-11-30T01:00:00Z";
    assert_eq!(
        redeem_code(&c, &buyer, &code, later).unwrap()["id"],
        json!(card)
    );
    cards::prune_failures(&c, "2026-12-01T00:00:00Z").unwrap();
    let left: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM market_voucher_redeem_failures",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(left, 0);
}
#[test]
fn unpaid_orders_release_stock_without_reviving_old_claims() {
    let (c, seller, buyer) = fixture(100);
    let card = issue(&c, &seller, 100);
    let later = "2026-11-30T01:00:00Z";
    let item = listing(&c, &seller, &card);
    let oid = buy(&c, &buyer, &item);
    assert!(view(&c, &buyer, "order", &oid, later).unwrap()["instructions"].is_null());
    assert!(listings::unlist_cards(&c, &seller, std::slice::from_ref(&card), AT).is_err());
    orders::expire_orders(&c, later).unwrap();
    assert_eq!(state(&c, &card), "listed");
    orders::act(
        &c,
        &buyer,
        &oid,
        2,
        orders::Operation::Late,
        Some("Bank confirmed late payment"),
        later,
    )
    .unwrap();
    let third = actor(&c, "operator");
    orders::resolve(
        &c,
        &third,
        &oid,
        3,
        orders::Decision::CloseLate,
        "Bank transfer returned",
        later,
    )
    .unwrap();
    listings::unlist_cards(&c, &seller, std::slice::from_ref(&card), later).unwrap();
    redeem_own(&c, &seller, &card, later).unwrap();
    assert_eq!(balance(&c, &buyer), 0);
    assert!(!audit::order_broken(&c, &oid).unwrap());
}
#[test]
fn false_payment_correction_retains_original_evidence_and_does_not_move_money() {
    let (c, seller, buyer) = fixture(1000);
    let card = issue(&c, &seller, 1000);
    let item = listing(&c, &seller, &card);
    let oid = buy(&c, &buyer, &item);
    orders::act(&c, &buyer, &oid, 1, orders::Operation::Paid, None, AT).unwrap();
    orders::act(
        &c,
        &seller,
        &oid,
        2,
        orders::Operation::Dispute,
        Some("Bank found no matching receipt"),
        AT,
    )
    .unwrap();
    let handler = actor(&c, "operator");
    orders::resolve(
        &c,
        &handler,
        &oid,
        3,
        orders::Decision::FalsePayment,
        "Payment statement reviewed",
        AT,
    )
    .unwrap();
    assert!(read::handler_can_read(&c, &handler.user_id, &oid).unwrap());
    let price = unit(&c, &item);
    assert!(
        transaction(&c, |tx| orders::buy(
            tx,
            &buyer,
            &item,
            1,
            1,
            price,
            "192.0.2.7",
            AT
        ))
        .is_err()
    );
    assert!(
        orders::resolve(
            &c,
            &buyer,
            &oid,
            4,
            orders::Decision::ClearRestriction,
            "Correction",
            AT
        )
        .is_err()
    );
    orders::resolve(
        &c,
        &handler,
        &oid,
        4,
        orders::Decision::ClearRestriction,
        "New evidence reverses the decision",
        AT,
    )
    .unwrap();
    assert!(orders::restriction(&c, &oid).unwrap().is_none());
    assert!(!read::handler_can_read(&c, &handler.user_id, &oid).unwrap());
    assert_eq!(balance(&c, &buyer), 0);
    assert_ne!(buy(&c, &buyer, &item), oid);
}
#[test]
fn owner_delegates_disputes_and_a_suspended_seller_cannot_sell() {
    let (c, seller, buyer) = fixture(100);
    let owner = actor(&c, "owner");
    let operator = actor(&c, "operator");
    let email: String = c
        .query_row(
            "SELECT email_normalized FROM users WHERE id=?1",
            params![operator.user_id],
            |r| r.get(0),
        )
        .unwrap();
    let own_email: String = c
        .query_row(
            "SELECT email_normalized FROM users WHERE id=?1",
            params![owner.user_id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(trust::set_dispute_handler_tx(&c, &owner.user_id, &own_email, 0, true, AT).is_err());
    assert!(trust::set_dispute_handler_tx(&c, &owner.user_id, &email, 1, true, AT).is_err());
    trust::set_dispute_handler_tx(&c, &owner.user_id, &email, 0, true, AT).unwrap();
    assert!(trust::dispute_handler_tx(&c, &operator.user_id).unwrap());
    trust::set_dispute_handler_tx(&c, &owner.user_id, &email, 1, false, AT).unwrap();
    assert!(!trust::dispute_handler_tx(&c, &operator.user_id).unwrap());

    let card = issue(&c, &seller, 100);
    let item = listing(&c, &seller, &card);
    trust::set_suspension_tx(
        &c,
        &owner.user_id,
        &seller.user_id,
        0,
        true,
        "Chargeback",
        AT,
    )
    .unwrap();
    assert!(
        trust::set_suspension_tx(&c, &owner.user_id, &seller.user_id, 0, false, "Stale", AT)
            .is_err()
    );
    let market = view(&c, &buyer, "listings", "", AT).unwrap();
    assert!(market["items"].as_array().unwrap().is_empty());
    let price = unit(&c, &item);
    assert!(
        transaction(&c, |tx| orders::buy(
            tx,
            &buyer,
            &item,
            1,
            1,
            price,
            "192.0.2.7",
            AT
        ))
        .is_err()
    );
    trust::set_suspension_tx(
        &c,
        &owner.user_id,
        &seller.user_id,
        1,
        false,
        "Reviewed",
        AT,
    )
    .unwrap();
    buy(&c, &buyer, &item);
}

#[test]
fn public_listings_show_terms_but_never_payment_details() {
    let (c, seller, buyer) = fixture(10_100);
    let small = issue(&c, &seller, 100);
    let large = issue(&c, &seller, 10_000);
    listing(&c, &seller, &small);
    listing(&c, &seller, &large);
    let query = |value: Value| -> read::PublicQuery { serde_json::from_value(value).unwrap() };

    let anonymous = read::public_listings(&c, None, &query(json!({})), AT).unwrap();
    assert_eq!(anonymous["trading"], json!(true));
    assert_eq!(anonymous["items"].as_array().unwrap().len(), 2);
    let text = anonymous.to_string();
    assert!(!text.contains("Reference account A") && !text.contains(&seller.user_id));
    assert_eq!(anonymous["items"][0]["sellerTag"], json!(""));

    let one_face =
        read::public_listings(&c, Some(&buyer.user_id), &query(json!({"face":100})), AT).unwrap();
    assert_eq!(one_face["items"].as_array().unwrap().len(), 1);
    assert_eq!(one_face["items"][0]["faceMinor"], json!(100));
    assert_ne!(one_face["items"][0]["sellerTag"], json!(""));
    assert_eq!(one_face["items"][0]["mine"], json!(false));
    // Sellers see their own listings exactly as buyers do, marked as theirs.
    let own = read::public_listings(&c, Some(&seller.user_id), &query(json!({})), AT).unwrap();
    let own = own["items"].as_array().unwrap();
    assert_eq!(own.len(), 2);
    assert!(own.iter().all(|item| item["mine"] == json!(true)));
    assert!(read::public_listings(&c, None, &query(json!({"face":200})), AT).is_err());

    // One listing by ID ignores the face filter; one off the market is empty.
    let small_id = one_face["items"][0]["id"].as_str().unwrap().to_owned();
    let one =
        read::public_listings(&c, None, &query(json!({"id":small_id,"face":10_000})), AT).unwrap();
    assert_eq!(one["items"].as_array().unwrap().len(), 1);
    assert_eq!(one["items"][0]["id"], json!(small_id));
    assert_eq!(one["items"][0]["purchasable"], json!(true));
    let none = read::public_listings(&c, None, &query(json!({"id":"missing"})), AT).unwrap();
    assert!(none["items"].as_array().unwrap().is_empty());
    assert!(read::public_listings(&c, None, &query(json!({"id":"x".repeat(101)})), AT).is_err());
    // A card that would not fit the seller's outflow cap stays listed but is
    // not purchasable; the cap itself is never shown.
    c.execute(
        "UPDATE market_wallet_policy SET transfer_max_minor=5000",
        [],
    )
    .unwrap();
    let capped = read::public_listings(&c, None, &query(json!({})), AT).unwrap();
    let purchasable = |face: i64| {
        capped["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["faceMinor"] == json!(face))
            .unwrap()["purchasable"]
            .clone()
    };
    assert_eq!(
        (purchasable(100), purchasable(10_000)),
        (json!(true), json!(false))
    );
    assert!(!capped.to_string().contains("Remaining"));

    // Pausing wallet transfers is the voucher market's emergency stop.
    c.execute("UPDATE market_wallet_policy SET transfers_paused=1", [])
        .unwrap();
    let closed = read::public_listings(&c, None, &query(json!({})), AT).unwrap();
    assert_eq!(closed["trading"], json!(false));
    assert!(closed["items"].as_array().unwrap().is_empty());
}

#[test]
fn price_tiers_group_cards_and_unlisting_leaves_reserved_cards() {
    let (c, seller, buyer) = fixture(1_500);
    let first = issue(&c, &seller, 100);
    let id = listing(&c, &seller, &first);
    let more: Vec<String> = (0..3).map(|_| issue(&c, &seller, 100)).collect();
    let other = issue(&c, &seller, 1000);
    let list = |ids: &[String], bps: i64| {
        transaction(&c, |tx| {
            listings::list_cards(tx, vault(), &seller, ids, bps, AT)
        })
    };
    // Cards of one face at one price share a listing; faces never mix.
    assert_eq!(list(&more, 5_000).unwrap()["id"], json!(id));
    assert_ne!(listing(&c, &seller, &other), id);
    assert!(list(&more, 5_000).is_err(), "listed cards are not unused");
    let mine = |c: &Connection| -> Value {
        view(c, &seller, "myListings", "", AT).unwrap()["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == json!(id))
            .cloned()
            .unwrap()
    };
    assert_eq!(mine(&c)["stock"], json!(4));
    assert_eq!(mine(&c)["version"], json!(1));
    assert!(mine(&c)["hiddenReason"].is_null());

    // A buyer holding version 1 still orders after more cards joined.
    buy(&c, &buyer, &id);
    let locked: String = c
        .query_row(
            "SELECT id FROM market_voucher_cards WHERE listing_id=?1 AND state='locked'",
            params![id],
            |r| r.get(0),
        )
        .unwrap();
    let listed: Vec<String> = c
        .prepare("SELECT id FROM market_voucher_cards WHERE listing_id=?1 AND state='listed' ORDER BY id")
        .unwrap()
        .query_map(params![id], |r| r.get(0))
        .unwrap()
        .collect::<crate::db::Result<_>>()
        .unwrap();
    let unlist = |who: &AuthSession, ids: &[String]| {
        transaction(&c, |tx| listings::unlist_cards(tx, who, ids, AT))
    };
    assert!(unlist(&buyer, &listed).is_err(), "only the seller unlists");
    assert!(
        unlist(&seller, std::slice::from_ref(&locked)).is_err(),
        "reserved cards stay with the order"
    );
    unlist(&seller, &listed).unwrap();
    assert_eq!(mine(&c)["stock"], json!(0));
    assert_eq!(mine(&c)["hiddenReason"], json!("empty"));
    let count = |state: &str| -> i64 {
        c.query_row(
            "SELECT COUNT(*) FROM market_voucher_cards WHERE holder=?1 AND state=?2 AND face_minor=100",
            params![seller.user_id, state],
            |r| r.get(0),
        )
        .unwrap()
    };
    assert_eq!((count("held"), count("locked")), (3, 1));

    // The tier kept its terms, so listing again rejoins it.
    assert_eq!(list(&listed, 5_000).unwrap()["id"], json!(id));
    // Another price is another tier; moving there leaves the rest behind.
    let moved = transaction(&c, |tx| {
        listings::reprice_cards(tx, &seller, &listed[..2], 6_000, AT)
    })
    .unwrap();
    assert_ne!(moved["id"], json!(id));
    assert_eq!(mine(&c)["stock"], json!(1));
    // Moving cards to the tier they are in changes nothing.
    assert_eq!(
        transaction(&c, |tx| listings::reprice_cards(
            tx,
            &seller,
            &listed[..2],
            6_000,
            AT
        ))
        .unwrap()["id"],
        moved["id"]
    );
    c.execute("UPDATE market_wallet_policy SET transfers_paused=1", [])
        .unwrap();
    assert_eq!(mine(&c)["hiddenReason"], json!("closed"));
}

#[test]
fn one_payment_setup_feeds_every_listing_and_a_currency_switch_reprices() {
    let (c, seller, buyer) = fixture(1_200);
    let small = issue(&c, &seller, 100);
    assert!(
        listings::list_cards(
            &c,
            vault(),
            &seller,
            std::slice::from_ref(&small),
            10_000,
            AT
        )
        .is_err(),
        "listing needs a payment setup"
    );
    assert!(save_payment(&c, &seller, 1, &payment("USD")).is_err());
    save_payment(&c, &seller, 0, &payment("USD")).unwrap();
    assert!(
        save_payment(&c, &seller, 0, &payment("USD")).is_err(),
        "a stale version is refused"
    );
    let small_listing = listing(&c, &seller, &small);
    let large = issue(&c, &seller, 1000);
    let large_listing = listing(&c, &seller, &large);
    let again = issue(&c, &seller, 100);
    assert_eq!(
        listing(&c, &seller, &again),
        small_listing,
        "one listing per face value and price"
    );
    listings::unlist_cards(&c, &seller, std::slice::from_ref(&again), AT).unwrap();
    let order = buy(&c, &buyer, &small_listing);

    // Same currency: the new account reaches every listing as a new version.
    let mut updated = payment("USD");
    updated.instructions = "Reference account B".into();
    save_payment(&c, &seller, 1, &updated).unwrap();
    let terms = view(&c, &seller, "listing", &large_listing, AT).unwrap();
    assert_eq!(terms["instructions"], json!("Reference account B"));
    assert_eq!(terms["version"], json!(2));
    let profile = view(&c, &seller, "paymentProfile", "", AT).unwrap();
    assert_eq!(profile["payment"]["version"], json!(2));
    // The open order keeps the account it was placed under.
    orders::act(&c, &buyer, &order, 1, orders::Operation::Paid, None, AT).unwrap();
    let detail = view(&c, &buyer, "order", &order, AT).unwrap();
    assert_eq!(detail["instructions"], json!("Reference account A"));

    // Prices follow the face value, so a switch to CNY keeps both listings on
    // sale at the live rate: $10.00 x 7.2 x 0.5 = 36.00 yuan.
    let now = parse_time(AT).unwrap().timestamp();
    c.execute(
        "INSERT INTO market_fx_rate_cache(id,rate_micros,source_timestamp,fetched_at) VALUES(1,7200000,?1,?1)",
        params![now - 3600],
    )
    .unwrap();
    let saved = save_payment(&c, &seller, 2, &payment("CNY")).unwrap();
    assert_eq!(saved["delisted"], json!(0));
    let market = view(&c, &buyer, "listings", "", AT).unwrap();
    let small_item = market["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == json!(small_listing))
        .cloned();
    assert!(small_item.is_none(), "its only card is in the open order");
    let large_item = market["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == json!(large_listing))
        .cloned()
        .unwrap();
    assert_eq!(
        (
            large_item["currency"].clone(),
            large_item["priceMinor"].clone()
        ),
        (json!("CNY"), json!(3_600))
    );
    let terms = view(&c, &seller, "listing", &large_listing, AT).unwrap();
    assert_eq!(terms["version"], json!(3));
    // A price the buyer did not see is refused, the live one goes through.
    let version = 3;
    assert!(matches!(
        transaction(&c, |tx| orders::buy(
            tx,
            &buyer,
            &large_listing,
            version,
            1,
            3_500,
            "192.0.2.7",
            AT
        )),
        Err(AppError::Conflict(message)) if message.contains("price moved")
    ));
    // A stale rate takes CNY listings off the market and refuses orders.
    c.execute(
        "UPDATE market_fx_rate_cache SET source_timestamp=?1",
        params![now - 3 * 24 * 3600],
    )
    .unwrap();
    let market = view(&c, &buyer, "listings", "", AT).unwrap();
    assert!(market["items"].as_array().unwrap().is_empty());
    let mine = view(&c, &seller, "myListings", "", AT).unwrap();
    let large_mine = mine["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == json!(large_listing))
        .cloned()
        .unwrap();
    assert_eq!(large_mine["hiddenReason"], json!("rate"));
    assert!(large_mine["priceMinor"].is_null());
    assert!(matches!(
        transaction(&c, |tx| orders::buy(
            tx,
            &buyer,
            &large_listing,
            version,
            1,
            3_600,
            "192.0.2.7",
            AT
        )),
        Err(AppError::Conflict(message)) if message.contains("exchange rate")
    ));
    // Outside the Owner's range is refused; inside it is accepted.
    let large_card = std::slice::from_ref(&large);
    assert!(listings::reprice_cards(&c, &seller, large_card, 16_000, AT).is_err());
    assert!(listings::reprice_cards(&c, &seller, large_card, 12_345, AT).is_err());
    let tier = listings::reprice_cards(&c, &seller, large_card, 12_000, AT).unwrap();
    let tier = tier["id"].as_str().unwrap();
    assert_eq!(
        view(&c, &seller, "listing", tier, AT).unwrap()["multiplierBps"],
        json!(12_000)
    );
    // The emptied tier closed.
    let active: bool = c
        .query_row(
            "SELECT active FROM market_voucher_listings WHERE id=?1",
            params![large_listing],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!active);
}

#[test]
fn selected_cards_redeem_together_and_show_one_by_one() {
    let (c, seller, _) = fixture(1_300);
    let cards: Vec<String> = (0..3).map(|_| issue(&c, &seller, 100)).collect();
    let ten = issue(&c, &seller, 1000);
    c.execute(
        "UPDATE market_voucher_cards SET frozen=1 WHERE id=?1",
        params![cards[0]],
    )
    .unwrap();
    let redeem = |ids: &[String]| transaction(&c, |tx| cards::redeem_cards(tx, &seller, ids, AT));
    assert!(redeem(&cards).is_err(), "frozen cards are refused");
    assert!(redeem(&[cards[1].clone(), cards[1].clone()]).is_err());
    assert!(reveal(&c, &seller, std::slice::from_ref(&cards[0]), AT).is_err());
    let before = balance(&c, &seller);
    let redeemed = redeem(&cards[1..]).unwrap();
    assert_eq!(redeemed["creditedMinor"], json!(200));
    assert_eq!(
        balance(&c, &seller) - before,
        units_from_minor(200).unwrap()
    );
    let held = own_cards(&c, &seller, "", 0);
    assert_eq!(held["items"].as_array().unwrap().len(), 2);
    assert_eq!(held["summary"][0]["faceMinor"], json!(100));
    assert_eq!(held["summary"][0]["held"], json!(0));
    assert_eq!(held["summary"][0]["frozen"], json!(1));
    assert_eq!(held["summary"][1]["held"], json!(1));
    // Frozen cards have their own filter and leave "held".
    assert!(
        own_cards(&c, &seller, "held", 100)["items"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let frozen = own_cards(&c, &seller, "frozen", 0);
    assert_eq!(frozen["items"].as_array().unwrap().len(), 1);
    assert_eq!(frozen["items"][0]["id"], json!(cards[0]));
    let tens = own_cards(&c, &seller, "held", 1000);
    assert_eq!(tens["items"][0]["id"], json!(ten));
    assert_eq!(tens["items"][0]["hasCode"], json!(true));
    assert!(tens["items"][0]["issuedAt"].is_string());
    assert!(!tens.to_string().contains("code_cipher"));
    assert_eq!(
        own_cards(&c, &seller, "redeemed", 0)["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(audit::audit_tx(&c, AT).unwrap(), 0);

    // A replayed batch still reports what it credited.
    let replay = || {
        transaction(&c, |tx| {
            http::apply_once(
                tx,
                &seller,
                "redeem-batch",
                "user",
                &Action::RedeemCards {
                    card_ids: vec![ten.clone()],
                },
                AT,
                |tx, time| cards::redeem_cards(tx, &seller, std::slice::from_ref(&ten), time),
            )
        })
    };
    assert_eq!(replay().unwrap()["creditedMinor"], json!(1000));
    let again = replay().unwrap();
    assert_eq!(
        (again["creditedMinor"].clone(), again["replayed"].clone()),
        (json!(1000), json!(true))
    );
}

#[test]
fn text_fields_keep_one_line_break_style_and_tabs() {
    assert_eq!(bounded(" a\r\nb\rc\td ", 20).unwrap(), "a\nb\nc\td");
    assert!(bounded("a\u{7}b", 20).is_err());
    assert!(bounded("\r\n", 20).is_err());
    // The limit applies to the stored, normalised text.
    assert_eq!(bounded("ab\r\ncd", 5).unwrap(), "ab\ncd");
}

#[test]
fn saving_the_same_payment_setup_changes_nothing() {
    let (c, seller, _) = fixture(100);
    let card = issue(&c, &seller, 100);
    let item = listing(&c, &seller, &card);
    let before = view(&c, &seller, "listing", &item, AT).unwrap()["version"].clone();
    let saved = save_payment(&c, &seller, 1, &payment("USD")).unwrap();
    assert_eq!(saved["delisted"], json!(0));
    assert_eq!(payment_version(&c, &seller), 1);
    assert_eq!(
        view(&c, &seller, "listing", &item, AT).unwrap()["version"],
        before
    );
    assert!(
        save_payment(&c, &seller, 0, &payment("USD")).is_err(),
        "still versioned"
    );
    let mut bad = payment("USD");
    bad.currency = "EUR".into();
    assert!(bad.validated().is_err());
}

#[test]
fn a_dispute_does_not_hide_the_seller_but_an_unanswered_payment_does() {
    let (c, seller, buyer) = fixture(200);
    let first = issue(&c, &seller, 100);
    let item = listing(&c, &seller, &first);
    let second = issue(&c, &seller, 100);
    assert_eq!(listing(&c, &seller, &second), item);
    let oid = buy(&c, &buyer, &item);
    orders::act(&c, &buyer, &oid, 1, orders::Operation::Paid, None, AT).unwrap();
    let later = "2026-11-30T01:30:00Z";
    let visible = |who: &AuthSession| {
        view(&c, who, "myListings", "", later).unwrap()["items"][0]["hiddenReason"].clone()
    };
    assert_eq!(visible(&seller), json!("overdue"));
    orders::act(
        &c,
        &seller,
        &oid,
        2,
        orders::Operation::Dispute,
        Some("Bank found no matching receipt"),
        AT,
    )
    .unwrap();
    assert_eq!(visible(&seller), Value::Null);
}

#[test]
fn an_order_escalated_by_silence_still_hides_the_seller() {
    let (c, seller, buyer) = fixture(200);
    let card = issue(&c, &seller, 100);
    let item = listing(&c, &seller, &card);
    let oid = buy(&c, &buyer, &item);
    orders::act(&c, &buyer, &oid, 1, orders::Operation::Paid, None, AT).unwrap();
    let later = "2026-12-01T01:00:00Z";
    orders::expire_orders(&c, later).unwrap();
    assert_eq!(
        view(&c, &seller, "myListings", "", later).unwrap()["items"][0]["hiddenReason"],
        json!("overdue")
    );
}

#[test]
fn a_handler_delivers_even_when_the_buyer_can_no_longer_trade() {
    let (c, seller, buyer) = fixture(100);
    let card = issue(&c, &seller, 100);
    let item = listing(&c, &seller, &card);
    let oid = buy(&c, &buyer, &item);
    orders::act(&c, &buyer, &oid, 1, orders::Operation::Paid, None, AT).unwrap();
    orders::act(
        &c,
        &seller,
        &oid,
        2,
        orders::Operation::Dispute,
        Some("Bank found no matching receipt"),
        AT,
    )
    .unwrap();
    c.execute(
        "UPDATE users SET email_verified_at=NULL WHERE id=?1",
        params![buyer.user_id],
    )
    .unwrap();
    let handler = actor(&c, "operator");
    orders::resolve(
        &c,
        &handler,
        &oid,
        3,
        orders::Decision::Deliver,
        "Payment verified against bank record",
        AT,
    )
    .unwrap();
    assert_eq!(
        view(&c, &seller, "order", &oid, AT).unwrap()["state"],
        "delivered"
    );
    assert_eq!(state(&c, &card), "held");
}
