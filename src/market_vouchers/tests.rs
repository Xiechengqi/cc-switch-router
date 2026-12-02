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
fn issue(c: &Connection, a: &AuthSession, face: i64) -> String {
    let batch = transaction(c, |tx| cards::issue(tx, a, face, 1, AT)).unwrap();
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
/// Lists one card at half its face value, creating the seller's USD payment
/// setup first.
fn listing(c: &Connection, a: &AuthSession, card: &str) -> String {
    if payment_version(c, a) == 0 {
        orders::save_payment(c, a, 0, &payment("USD"), AT).unwrap();
    }
    orders::publish(c, a, &[card.into()], 5_000, AT).unwrap()["id"]
        .as_str()
        .unwrap()
        .into()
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
        assert!(cards::issue(&c, &seller, 200, 1, AT).is_err());
        assert!(cards::issue(&c, &seller, face, 2, AT).is_err());
        let card = issue(&c, &seller, face);
        assert_eq!(balance(&c, &seller), 0);
        assert!(!audit::card_broken(&c, &card).unwrap());
        cards::redeem(&c, &seller, cards::Credential::Held(&card), AT).unwrap();
        assert!(cards::redeem(&c, &seller, cards::Credential::Held(&card), AT).is_err());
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
    assert!(transaction(&c, |tx| cards::issue(tx, &seller, 100, 2, AT)).is_err());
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
    orders::reprice(&c, &seller, &item, 1, 15_000, AT).unwrap();
    let detail = view(&c, &buyer, "order", &oid, AT).unwrap();
    assert_eq!(detail["priceMinor"], 500);
    assert_eq!(detail["multiplierBps"], 5_000);
    assert_eq!(detail["faceMinor"], 1000);
    assert_eq!(
        outgoing_units_tx(&c, &seller.user_id, MIDNIGHT).unwrap(),
        units_from_minor(1000).unwrap()
    );
    assert!(cards::prepare(&c, &seller, &[card.clone()], MIDNIGHT).is_err());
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
    assert!(cards::redeem(&c, &seller, cards::Credential::Held(&card), MIDNIGHT).is_err());
    cards::redeem(
        &c,
        &buyer,
        cards::Credential::Held(&card),
        "2026-12-02T00:02:00Z",
    )
    .unwrap();
    assert_eq!(balance(&c, &buyer), units_from_minor(1000).unwrap());
    assert_eq!(audit::audit_tx(&c, "2026-12-02T00:02:00Z").unwrap(), 0);
}
#[test]
fn recovering_an_export_receipt_never_repeats_a_secret() {
    let (c, seller, buyer) = fixture(100);
    let card = issue(&c, &seller, 100);
    let command = Action::PrepareExport {
        face_minor: 100,
        quantity: 1,
    };
    let key = "saved-file-intent";
    let prepare = || {
        transaction(&c, |tx| {
            http::apply_once(tx, &seller, key, "user", &command, AT, |tx, t| {
                cards::prepare(tx, &seller, std::slice::from_ref(&card), t)
            })
        })
    };
    let draft = prepare().unwrap();
    let eid = draft["id"].as_str().unwrap();
    let code = draft["codes"][0]["code"].as_str().unwrap();
    let token = draft["token"].as_str().unwrap();
    let receipt = json!({"id":eid,"replayed":true});
    assert_eq!(prepare().unwrap(), receipt);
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
                quantity: 1
            },
            AT,
            |_, _| panic!("must detect a changed intent")
        ))
        .is_err()
    );
    assert!(cards::redeem(&c, &buyer, cards::Credential::Bearer(code), AT).is_err());
    // With a payment setup, so only the exported card can refuse the listing.
    orders::save_payment(&c, &seller, 0, &payment("USD"), AT).unwrap();
    assert!(
        transaction(&c, |tx| orders::publish(
            tx,
            &seller,
            std::slice::from_ref(&card),
            10_000,
            AT
        ))
        .is_err()
    );
    assert!(cards::activate(&c, &seller, eid, "wrong token", AT).is_err());
    cards::activate(&c, &seller, eid, token, AT).unwrap();
    assert!(cards::cancel(&c, &seller, eid, AT).is_err());
    assert!(cards::redeem(&c, &seller, cards::Credential::Held(&card), AT).is_err());
    let redeem = || {
        transaction(&c, |tx| {
            http::apply_once(
                tx,
                &buyer,
                "redeem-intent",
                "user",
                &Action::RedeemCode { code: code.into() },
                AT,
                |conn, t| cards::redeem(conn, &buyer, cards::Credential::Bearer(code), t),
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
    assert!(cards::redeem(&c, &seller, cards::Credential::Bearer(code), AT).is_err());
    assert_eq!(balance(&c, &buyer), units_from_minor(100).unwrap());
    assert_eq!(
        outgoing_units_tx(&c, &seller.user_id, AT).unwrap(),
        units_from_minor(100).unwrap()
    );
    assert_eq!(audit::audit_tx(&c, AT).unwrap(), 0);
}
#[test]
fn exported_codes_match_their_denominations_in_a_mixed_batch() {
    let (c, seller, buyer) = fixture(1100);
    let ten = issue(&c, &seller, 1000);
    let one = issue(&c, &seller, 100);
    let draft = transaction(&c, |tx| {
        cards::prepare(tx, &seller, &[ten.clone(), one.clone()], AT)
    })
    .unwrap();
    let code_records = draft["codes"].as_array().unwrap();
    assert_eq!(code_records.len(), 2);
    let export = draft["id"].as_str().unwrap();
    assert_eq!(draft["expiresAt"], after(AT, 15).unwrap());
    transaction(&c, |tx| {
        cards::activate(tx, &seller, export, draft["token"].as_str().unwrap(), AT)
    })
    .unwrap();
    for ((card, face), record) in [(ten, 1000), (one, 100)].into_iter().zip(code_records) {
        assert_eq!(record["faceMinor"], face);
        let before = balance(&c, &buyer);
        let result = transaction(&c, |tx| {
            cards::redeem(
                tx,
                &buyer,
                cards::Credential::Bearer(record["code"].as_str().unwrap()),
                AT,
            )
        })
        .unwrap();
        assert_eq!(result["id"], card);
        assert_eq!(
            balance(&c, &buyer) - before,
            units_from_minor(face).unwrap()
        );
    }
}

#[test]
fn expired_drafts_and_unpaid_orders_release_stock_without_reviving_old_claims() {
    let (c, seller, buyer) = fixture(100);
    let card = issue(&c, &seller, 100);
    let draft = cards::prepare(&c, &seller, std::slice::from_ref(&card), AT).unwrap();
    let later = "2026-11-30T01:00:00Z";
    cards::expire_exports(&c, later).unwrap();
    assert!(
        cards::activate(
            &c,
            &seller,
            draft["id"].as_str().unwrap(),
            draft["token"].as_str().unwrap(),
            later
        )
        .is_err()
    );
    let item = listing(&c, &seller, &card);
    let oid = buy(&c, &buyer, &item);
    assert!(view(&c, &buyer, "order", &oid, later).unwrap()["instructions"].is_null());
    orders::delist(&c, &seller, &item, 1, AT).unwrap();
    orders::expire_orders(&c, later).unwrap();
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
    cards::redeem(&c, &seller, cards::Credential::Held(&card), later).unwrap();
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

    // Pausing wallet transfers is the voucher market's emergency stop.
    c.execute("UPDATE market_wallet_policy SET transfers_paused=1", [])
        .unwrap();
    let closed = read::public_listings(&c, None, &query(json!({})), AT).unwrap();
    assert_eq!(closed["trading"], json!(false));
    assert!(closed["items"].as_array().unwrap().is_empty());
}

#[test]
fn restock_and_withdraw_move_stock_but_keep_the_terms_buyers_reviewed() {
    let (c, seller, buyer) = fixture(1_500);
    let first = issue(&c, &seller, 100);
    let id = listing(&c, &seller, &first);
    let more: Vec<String> = (0..3).map(|_| issue(&c, &seller, 100)).collect();
    let other = issue(&c, &seller, 1000);
    let restock = |ids: &[String], version: i64| {
        transaction(&c, |tx| orders::restock(tx, &seller, &id, version, ids, AT))
    };
    assert!(
        restock(std::slice::from_ref(&other), 1).is_err(),
        "faces never mix"
    );
    assert!(restock(&more, 2).is_err(), "a stale version is refused");
    restock(&more, 1).unwrap();
    let mine = |c: &Connection| view(c, &seller, "myListings", "", AT).unwrap()["items"][0].clone();
    assert_eq!(mine(&c)["stock"], json!(4));
    assert_eq!(mine(&c)["version"], json!(1));
    assert!(mine(&c)["hiddenReason"].is_null());

    // A buyer holding version 1 still orders after the restock.
    buy(&c, &buyer, &id);
    let withdraw = |who: &AuthSession, quantity: i64| {
        transaction(&c, |tx| orders::withdraw(tx, who, &id, 1, quantity, AT))
    };
    assert!(withdraw(&buyer, 1).is_err(), "only the seller withdraws");
    assert!(
        withdraw(&seller, 4).is_err(),
        "reserved cards stay with the order"
    );
    withdraw(&seller, 3).unwrap();
    assert_eq!(mine(&c)["stock"], json!(0));
    assert_eq!(mine(&c)["hiddenReason"], json!("empty"));
    let count = |state: &str| -> i64 {
        c.query_row(
            "SELECT COUNT(*) FROM market_voucher_cards WHERE holder=?1 AND state=?2",
            params![seller.user_id, state],
            |r| r.get(0),
        )
        .unwrap()
    };
    assert_eq!((count("held"), count("locked")), (4, 1));

    // The listing kept its terms, so restocking it is one step.
    let back: Vec<String> = c
        .prepare("SELECT id FROM market_voucher_cards WHERE holder=?1 AND state='held' AND face_minor=100")
        .unwrap()
        .query_map(params![seller.user_id], |r| r.get(0))
        .unwrap()
        .collect::<crate::db::Result<_>>()
        .unwrap();
    restock(&back, 1).unwrap();
    c.execute("UPDATE market_wallet_policy SET transfers_paused=1", [])
        .unwrap();
    assert_eq!(mine(&c)["stock"], json!(3));
    assert_eq!(mine(&c)["hiddenReason"], json!("closed"));
}

#[test]
fn one_payment_setup_feeds_every_listing_and_a_currency_switch_reprices() {
    let (c, seller, buyer) = fixture(1_200);
    let small = issue(&c, &seller, 100);
    assert!(
        orders::publish(&c, &seller, std::slice::from_ref(&small), 10_000, AT).is_err(),
        "listing needs a payment setup"
    );
    assert!(orders::save_payment(&c, &seller, 1, &payment("USD"), AT).is_err());
    orders::save_payment(&c, &seller, 0, &payment("USD"), AT).unwrap();
    assert!(
        orders::save_payment(&c, &seller, 0, &payment("USD"), AT).is_err(),
        "a stale version is refused"
    );
    let small_listing = listing(&c, &seller, &small);
    let large = issue(&c, &seller, 1000);
    let large_listing = listing(&c, &seller, &large);
    let again = issue(&c, &seller, 100);
    assert!(
        orders::publish(&c, &seller, std::slice::from_ref(&again), 10_000, AT).is_err(),
        "one listing per face value"
    );
    let order = buy(&c, &buyer, &small_listing);

    // Same currency: the new account reaches every listing as a new version.
    let mut updated = payment("USD");
    updated.instructions = "Reference account B".into();
    orders::save_payment(&c, &seller, 1, &updated, AT).unwrap();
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
    let saved = orders::save_payment(&c, &seller, 2, &payment("CNY"), AT).unwrap();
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
    assert!(orders::reprice(&c, &seller, &large_listing, version, 16_000, AT).is_err());
    assert!(orders::reprice(&c, &seller, &large_listing, version, 12_345, AT).is_err());
    orders::reprice(&c, &seller, &large_listing, version, 12_000, AT).unwrap();
    assert_eq!(
        view(&c, &seller, "listing", &large_listing, AT).unwrap()["multiplierBps"],
        json!(12_000)
    );
}

#[test]
fn commands_pick_unused_cards_by_face_and_redeem_them_together() {
    let (c, seller, _) = fixture(1_300);
    let cards: Vec<String> = (0..3).map(|_| issue(&c, &seller, 100)).collect();
    issue(&c, &seller, 1000);
    c.execute(
        "UPDATE market_voucher_cards SET frozen=1 WHERE id=?1",
        params![cards[0]],
    )
    .unwrap();
    assert!(
        pick_held(&c, &seller.user_id, 100, 3).is_err(),
        "frozen cards are skipped"
    );
    assert!(pick_held(&c, &seller.user_id, 200, 1).is_err());
    let picked = pick_held(&c, &seller.user_id, 100, 2).unwrap();
    assert_eq!(picked, cards[1..].to_vec());
    let before = balance(&c, &seller);
    let redeemed = transaction(&c, |tx| cards::redeem_held(tx, &seller, &picked, AT)).unwrap();
    assert_eq!(redeemed["creditedMinor"], json!(200));
    assert_eq!(
        balance(&c, &seller) - before,
        units_from_minor(200).unwrap()
    );
    let inventory = view(&c, &seller, "inventory", "", AT).unwrap();
    assert_eq!(inventory["items"][0]["held"], json!(0));
    assert_eq!(inventory["items"][0]["frozen"], json!(1));
    assert_eq!(inventory["items"][1]["held"], json!(1));
    assert_eq!(audit::audit_tx(&c, AT).unwrap(), 0);

    // A replayed batch still reports what it credited.
    let replay = || {
        transaction(&c, |tx| {
            http::apply_once(
                tx,
                &seller,
                "redeem-batch",
                "user",
                &Action::RedeemHeld {
                    face_minor: 1000,
                    quantity: 1,
                },
                AT,
                |tx, time| {
                    let ids = pick_held(tx, &seller.user_id, 1000, 1)?;
                    cards::redeem_held(tx, &seller, &ids, time)
                },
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
