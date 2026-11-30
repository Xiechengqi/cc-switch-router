-- Funded wallet vouchers. The clearing account is keyed by immutable card ID.
CREATE TABLE market_voucher_policy (
    id INTEGER PRIMARY KEY CHECK(id=1),
    cutover INTEGER NOT NULL DEFAULT 0 CHECK(cutover IN (0,1)),
    issuing INTEGER NOT NULL DEFAULT 0 CHECK(issuing IN (0,1)),
    trading INTEGER NOT NULL DEFAULT 0 CHECK(trading IN (0,1)),
    exporting INTEGER NOT NULL DEFAULT 0 CHECK(exporting IN (0,1)),
    outstanding_minor INTEGER NOT NULL DEFAULT 1000000 CHECK(outstanding_minor BETWEEN 100 AND 100000000),
    payment_minutes INTEGER NOT NULL DEFAULT 30 CHECK(payment_minutes BETWEEN 5 AND 60),
    version INTEGER NOT NULL DEFAULT 1,
    CHECK(cutover OR NOT (issuing OR trading OR exporting))
);
INSERT INTO market_voucher_policy(id) VALUES(1);
CREATE TRIGGER market_voucher_cutover_final BEFORE UPDATE ON market_voucher_policy
WHEN OLD.cutover AND NOT NEW.cutover BEGIN SELECT RAISE(ABORT,'voucher cutover is final'); END;

CREATE TABLE market_voucher_batches (
    id TEXT PRIMARY KEY, issuer TEXT NOT NULL REFERENCES users(id),
    face_minor INTEGER NOT NULL CHECK(face_minor IN (100,1000,2000,5000,10000)),
    quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100), created_at TEXT NOT NULL
);
CREATE TABLE market_voucher_exports (
    id TEXT PRIMARY KEY, holder TEXT NOT NULL REFERENCES users(id),
    quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100),
    total_minor INTEGER NOT NULL CHECK(total_minor>0), ack_hash TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('draft','active','void')),
    expires_at TEXT NOT NULL, created_at TEXT NOT NULL, activated_at TEXT,
    CHECK((state='active')=(activated_at IS NOT NULL))
);
CREATE INDEX market_voucher_exports_due ON market_voucher_exports(state,expires_at);
CREATE INDEX market_voucher_exports_holder ON market_voucher_exports(holder,activated_at);
CREATE TABLE market_voucher_listings (
    id TEXT PRIMARY KEY, seller TEXT NOT NULL REFERENCES users(id),
    face_minor INTEGER NOT NULL CHECK(face_minor IN (100,1000,2000,5000,10000)),
    currency TEXT NOT NULL CHECK(currency IN ('USD','CNY')), price_minor INTEGER NOT NULL CHECK(price_minor>0),
    method TEXT NOT NULL, instructions TEXT NOT NULL, qr TEXT, active INTEGER NOT NULL CHECK(active IN(0,1)),
    version INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX market_voucher_listings_seller ON market_voucher_listings(seller,id);
CREATE TABLE market_voucher_orders (
    id TEXT PRIMARY KEY, listing_id TEXT NOT NULL REFERENCES market_voucher_listings(id),
    listing_version INTEGER NOT NULL, seller TEXT NOT NULL REFERENCES users(id), buyer TEXT NOT NULL REFERENCES users(id),
    face_minor INTEGER NOT NULL CHECK(face_minor IN (100,1000,2000,5000,10000)),
    quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100), price_minor INTEGER NOT NULL CHECK(price_minor>0),
    currency TEXT NOT NULL CHECK(currency IN('USD','CNY')), method TEXT NOT NULL, instructions TEXT NOT NULL, qr TEXT,
    state TEXT NOT NULL CHECK(state IN('awaiting_payment','paid','disputed','delivered','cancelled','expired','returned')),
    version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, deadline TEXT NOT NULL, created_ip TEXT NOT NULL, paid_at TEXT, delivered_at TEXT,
    late_state TEXT CHECK(late_state IN('open','closed')),
    CHECK((state IN ('paid','disputed','delivered','returned'))=(paid_at IS NOT NULL)),
    CHECK(late_state IS NULL OR state IN ('expired','cancelled')), CHECK(seller!=buyer), CHECK((state='delivered')=(delivered_at IS NOT NULL))
);
CREATE UNIQUE INDEX market_voucher_payment_reference ON market_voucher_orders(substr(id,-14));
CREATE INDEX market_voucher_orders_due ON market_voucher_orders(state,deadline);
CREATE INDEX market_voucher_orders_ip ON market_voucher_orders(created_ip,state);
CREATE INDEX market_voucher_orders_buyer ON market_voucher_orders(buyer,state,delivered_at);
CREATE INDEX market_voucher_orders_seller ON market_voucher_orders(seller,state,delivered_at);

CREATE TABLE market_voucher_cards (
    id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES market_voucher_batches(id),
    face_minor INTEGER NOT NULL CHECK(face_minor IN (100,1000,2000,5000,10000)),
    holder TEXT REFERENCES users(id), state TEXT NOT NULL,
    listing_id TEXT REFERENCES market_voucher_listings(id), order_id TEXT REFERENCES market_voucher_orders(id),
    export_id TEXT REFERENCES market_voucher_exports(id), code_hash TEXT UNIQUE,
    issued_journal TEXT NOT NULL UNIQUE REFERENCES market_journal_transactions(id),
    redeemed_journal TEXT UNIQUE REFERENCES market_journal_transactions(id),
    redeemed_by TEXT REFERENCES users(id), redeemed_at TEXT,
    frozen INTEGER NOT NULL DEFAULT 0 CHECK(frozen IN(0,1)), version INTEGER NOT NULL DEFAULT 1,
    CHECK(state IN('held','listed','locked','draft','exported','redeemed')),
    CHECK((state IN('held','listed','locked','draft'))=(holder IS NOT NULL)),
    CHECK((state IN('listed','locked'))=(listing_id IS NOT NULL)),
    CHECK((state='locked')=(order_id IS NOT NULL)),
    CHECK((export_id IS NULL)=(code_hash IS NULL)),
    CHECK((state IN('draft','exported') AND export_id IS NOT NULL) OR state='redeemed'
        OR (state IN('held','listed','locked') AND export_id IS NULL)),
    CHECK((state='redeemed')=(redeemed_journal IS NOT NULL)),
    CHECK((state='redeemed')=(redeemed_by IS NOT NULL)), CHECK((state='redeemed')=(redeemed_at IS NOT NULL))
);
CREATE INDEX market_voucher_cards_holder ON market_voucher_cards(holder,state,id);
CREATE INDEX market_voucher_cards_batch ON market_voucher_cards(batch_id);
CREATE INDEX market_voucher_batches_issuer ON market_voucher_batches(issuer,id);
CREATE INDEX market_voucher_cards_listing ON market_voucher_cards(listing_id,state,frozen,id);
CREATE INDEX market_voucher_cards_order ON market_voucher_cards(order_id);
CREATE INDEX market_voucher_cards_export ON market_voucher_cards(export_id);
CREATE INDEX market_voucher_cards_redeemed ON market_voucher_cards(redeemed_by,redeemed_at);
CREATE TABLE market_voucher_export_items (
    export_id TEXT NOT NULL REFERENCES market_voucher_exports(id),
    card_id TEXT NOT NULL REFERENCES market_voucher_cards(id), PRIMARY KEY(export_id,card_id)
);
CREATE INDEX market_voucher_export_items_card ON market_voucher_export_items(card_id,export_id);
CREATE TABLE market_voucher_order_items (
    order_id TEXT NOT NULL REFERENCES market_voucher_orders(id),
    card_id TEXT NOT NULL REFERENCES market_voucher_cards(id), PRIMARY KEY(order_id,card_id)
);
CREATE INDEX market_voucher_items_card ON market_voucher_order_items(card_id,order_id);
CREATE TABLE market_voucher_events (
    id INTEGER PRIMARY KEY, object_kind TEXT NOT NULL, object_id TEXT NOT NULL, action TEXT NOT NULL,
    actor TEXT, proof_id TEXT REFERENCES market_financial_request_proofs(id), note TEXT NOT NULL, created_at TEXT NOT NULL,
    CHECK((actor IS NULL)=(proof_id IS NULL)), CHECK(actor IS NOT NULL OR action IN('expire','expired','escalated'))
);
CREATE INDEX market_voucher_events_object ON market_voucher_events(object_kind,object_id,id);
CREATE UNIQUE INDEX market_voucher_delivered_once ON market_voucher_events(object_id)
    WHERE object_kind='order' AND action='delivered';
CREATE INDEX market_voucher_events_actor ON market_voucher_events(actor,action,created_at);
CREATE TABLE market_voucher_receipts (
    actor TEXT NOT NULL REFERENCES users(id), request_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
    object_id TEXT NOT NULL, proof_id TEXT NOT NULL REFERENCES market_financial_request_proofs(id),
    created_at TEXT NOT NULL, PRIMARY KEY(actor,request_key)
);
CREATE UNIQUE INDEX market_voucher_receipts_proof ON market_voucher_receipts(proof_id);
CREATE INDEX market_voucher_events_proof ON market_voucher_events(proof_id);
CREATE TRIGGER market_voucher_card_terms BEFORE UPDATE OF id,batch_id,face_minor,issued_journal ON market_voucher_cards
BEGIN SELECT RAISE(ABORT,'immutable issued card'); END;
CREATE TRIGGER market_voucher_card_final BEFORE UPDATE ON market_voucher_cards WHEN OLD.state='redeemed'
BEGIN SELECT RAISE(ABORT,'redeemed card is final'); END;
CREATE TRIGGER market_voucher_card_no_delete BEFORE DELETE ON market_voucher_cards BEGIN SELECT RAISE(ABORT,'immutable card'); END;
CREATE TRIGGER market_voucher_order_terms BEFORE UPDATE OF id,listing_id,listing_version,seller,buyer,face_minor,quantity,price_minor,currency,method,instructions,qr,created_at,deadline,created_ip ON market_voucher_orders
BEGIN SELECT RAISE(ABORT,'immutable voucher order terms'); END;
CREATE TRIGGER market_voucher_export_terms BEFORE UPDATE OF id,holder,quantity,total_minor,ack_hash,expires_at,created_at ON market_voucher_exports
BEGIN SELECT RAISE(ABORT,'immutable export terms'); END;
CREATE TRIGGER market_voucher_export_final BEFORE UPDATE ON market_voucher_exports WHEN OLD.state!='draft'
BEGIN SELECT RAISE(ABORT,'completed export is final'); END;
CREATE TRIGGER market_voucher_order_final BEFORE UPDATE OF state ON market_voucher_orders
WHEN OLD.state IN('delivered','cancelled','expired','returned') BEGIN SELECT RAISE(ABORT,'voucher order is final'); END;
-- A redeemed card contributes to buyer history only for its final on-platform
-- delivery. Repeated resales of the same card cannot build account limits.
CREATE VIEW market_voucher_redeemed_purchases AS
 SELECT o.buyer,o.seller,o.id AS order_id,v.face_minor AS minor
 FROM market_voucher_cards v
 JOIN market_voucher_order_items i ON i.card_id=v.id
 JOIN market_voucher_orders o ON o.id=i.order_id AND o.state='delivered' AND o.buyer=v.redeemed_by
 JOIN market_voucher_events e ON e.object_kind='order' AND e.object_id=o.id AND e.action='delivered'
 WHERE v.state='redeemed' AND v.export_id IS NULL AND NOT EXISTS(
    SELECT 1 FROM market_voucher_order_items later
    JOIN market_voucher_events d ON d.object_kind='order' AND d.object_id=later.order_id AND d.action='delivered'
    WHERE later.card_id=v.id AND d.id>e.id);
CREATE VIEW market_voucher_unsettled_payments AS
 SELECT seller,paid_at FROM market_voucher_orders WHERE state IN('paid','disputed')
 UNION ALL SELECT seller_id,paid_at FROM market_c2c_orders o WHERE status IN('paid','disputed')
 AND NOT EXISTS(SELECT 1 FROM market_c2c_payment_reviews r WHERE r.order_id=o.id);
CREATE VIEW market_voucher_flow AS
 SELECT seller AS sender,buyer AS recipient,quantity*face_minor AS minor,
        delivered_at AS settled_at FROM market_voucher_orders WHERE state IN('awaiting_payment','paid','disputed','delivered')
 UNION ALL SELECT holder,NULL,total_minor,activated_at FROM market_voucher_exports WHERE state='active'
 UNION ALL SELECT NULL,redeemed_by,face_minor,redeemed_at FROM market_voucher_cards WHERE state='redeemed' AND export_id IS NOT NULL;
CREATE TRIGGER market_voucher_batches_no_update BEFORE UPDATE ON market_voucher_batches
BEGIN SELECT RAISE(ABORT,'immutable voucher evidence'); END;
CREATE TRIGGER market_voucher_batches_no_delete BEFORE DELETE ON market_voucher_batches
BEGIN SELECT RAISE(ABORT,'immutable voucher evidence'); END;
CREATE TRIGGER market_voucher_receipts_no_update BEFORE UPDATE ON market_voucher_receipts
BEGIN SELECT RAISE(ABORT,'immutable voucher evidence'); END;
CREATE TRIGGER market_voucher_receipts_no_delete BEFORE DELETE ON market_voucher_receipts
BEGIN SELECT RAISE(ABORT,'immutable voucher evidence'); END;
CREATE TRIGGER market_voucher_export_items_sealed BEFORE INSERT ON market_voucher_export_items
WHEN EXISTS(SELECT 1 FROM market_voucher_events WHERE object_kind='export' AND object_id=NEW.export_id AND action='prepare')
BEGIN SELECT RAISE(ABORT,'sealed export inventory'); END;
CREATE TRIGGER market_voucher_export_items_no_update BEFORE UPDATE ON market_voucher_export_items
BEGIN SELECT RAISE(ABORT,'immutable export inventory'); END;
CREATE TRIGGER market_voucher_export_items_no_delete BEFORE DELETE ON market_voucher_export_items
BEGIN SELECT RAISE(ABORT,'immutable export inventory'); END;
CREATE TRIGGER market_voucher_order_items_sealed BEFORE INSERT ON market_voucher_order_items
WHEN EXISTS(SELECT 1 FROM market_voucher_events WHERE object_kind='order' AND object_id=NEW.order_id AND action='ordered')
BEGIN SELECT RAISE(ABORT,'sealed order inventory'); END;
CREATE TRIGGER market_voucher_order_items_no_update BEFORE UPDATE ON market_voucher_order_items
BEGIN SELECT RAISE(ABORT,'immutable voucher evidence'); END;
CREATE TRIGGER market_voucher_order_items_no_delete BEFORE DELETE ON market_voucher_order_items
BEGIN SELECT RAISE(ABORT,'immutable voucher evidence'); END;
CREATE TRIGGER market_voucher_events_no_update BEFORE UPDATE ON market_voucher_events
BEGIN SELECT RAISE(ABORT,'immutable voucher evidence'); END;
CREATE TRIGGER market_voucher_events_no_delete BEFORE DELETE ON market_voucher_events
BEGIN SELECT RAISE(ABORT,'immutable voucher evidence'); END;

-- Preserve historical posting IDs, seals, indexes and dependent evidence views.
DROP TRIGGER trg_market_journal_seal_validate;
PRAGMA legacy_alter_table = ON;
CREATE TABLE market_journal_postings_with_vouchers (
    id TEXT PRIMARY KEY,
    journal_id TEXT NOT NULL REFERENCES market_journal_transactions(id),
    account_kind TEXT NOT NULL CHECK (account_kind IN (
        'owner_clearing', 'wallet_available', 'wallet_held', 'unfulfilled',
        'provider_pending', 'provider_available', 'provider_held',
        'buyer_refund_held', 'owner_loss', 'platform_fee_revenue',
        'platform_commission_pending', 'platform_commission_revenue', 'voucher_outstanding'
    )),
    subject_id TEXT NOT NULL, asset_code TEXT NOT NULL CHECK (asset_code = 'USD'),
    signed_units INTEGER NOT NULL CHECK (signed_units != 0), created_at TEXT NOT NULL
);
INSERT INTO market_journal_postings_with_vouchers SELECT * FROM market_journal_postings;
DROP TABLE market_journal_postings;
ALTER TABLE market_journal_postings_with_vouchers RENAME TO market_journal_postings;
PRAGMA legacy_alter_table = OFF;
CREATE INDEX idx_market_journal_postings_journal ON market_journal_postings(journal_id);
CREATE INDEX idx_market_journal_postings_subject ON market_journal_postings(account_kind, subject_id, created_at);
CREATE TRIGGER trg_market_journal_postings_no_update BEFORE UPDATE ON market_journal_postings
BEGIN SELECT RAISE(ABORT, 'market journal posting is immutable'); END;
CREATE TRIGGER trg_market_journal_postings_no_delete BEFORE DELETE ON market_journal_postings
BEGIN SELECT RAISE(ABORT, 'market journal posting is immutable'); END;
CREATE TRIGGER trg_market_journal_postings_no_append_after_seal BEFORE INSERT ON market_journal_postings
WHEN EXISTS (SELECT 1 FROM market_journal_seals WHERE journal_id = NEW.journal_id)
BEGIN SELECT RAISE(ABORT, 'market journal is sealed'); END;
CREATE TRIGGER trg_market_journal_seal_validate BEFORE INSERT ON market_journal_seals BEGIN
    SELECT CASE WHEN (SELECT COUNT(*) FROM market_journal_postings WHERE journal_id = NEW.journal_id) != NEW.posting_count
        THEN RAISE(ABORT, 'market journal posting count mismatch') END;
    SELECT CASE WHEN (SELECT COALESCE(SUM(signed_units), 0) FROM market_journal_postings WHERE journal_id = NEW.journal_id) != 0
        THEN RAISE(ABORT, 'market journal is unbalanced') END;
    SELECT CASE WHEN EXISTS (SELECT 1 FROM market_journal_postings p
        JOIN market_journal_transactions j ON j.id = p.journal_id
        WHERE p.journal_id = NEW.journal_id AND p.asset_code != j.asset_code)
        THEN RAISE(ABORT, 'market journal asset mismatch') END;
END;
