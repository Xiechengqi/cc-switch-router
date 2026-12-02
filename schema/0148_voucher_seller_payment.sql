-- One payment setup per voucher seller. Every listing shows the same account,
-- so a seller changes it once instead of re-entering it for each face value.
-- Listings keep their own copy of the terms: orders snapshot them and the
-- listing version still guards what a buyer reviewed.
CREATE TABLE market_voucher_seller_payment (
    seller TEXT PRIMARY KEY REFERENCES users(id),
    currency TEXT NOT NULL CHECK(currency IN ('USD','CNY')),
    method TEXT NOT NULL, instructions TEXT NOT NULL, qr TEXT,
    version INTEGER NOT NULL CHECK(version>0), updated_at TEXT NOT NULL
);

-- Each seller starts from the payment setup of their newest active listing,
-- or of their newest listing when none is active (listing ids begin with a
-- microsecond timestamp). Taking an inactive one first would delist every
-- live listing priced in another currency below.
INSERT INTO market_voucher_seller_payment(seller,currency,method,instructions,qr,version,updated_at)
SELECT l.seller,l.currency,l.method,l.instructions,l.qr,1,l.created_at
FROM market_voucher_listings l
WHERE l.id=(SELECT x.id FROM market_voucher_listings x WHERE x.seller=l.seller ORDER BY x.active DESC,x.id DESC LIMIT 1);

-- One active listing per seller and face. Older duplicates are delisted:
-- their unreserved cards go back to the seller, reserved cards finish their
-- orders on the old listing exactly as after a manual delist.
UPDATE market_voucher_cards SET state='held',listing_id=NULL,version=version+1
WHERE state='listed' AND listing_id IN (
    SELECT o.id FROM market_voucher_listings o WHERE o.active=1 AND EXISTS(
        SELECT 1 FROM market_voucher_listings k
        WHERE k.active=1 AND k.seller=o.seller AND k.face_minor=o.face_minor AND k.id>o.id));
UPDATE market_voucher_listings SET active=0,version=version+1
WHERE active=1 AND EXISTS(
    SELECT 1 FROM market_voucher_listings k
    WHERE k.active=1 AND k.seller=market_voucher_listings.seller
      AND k.face_minor=market_voucher_listings.face_minor AND k.id>market_voucher_listings.id);

-- A listing priced in another currency than the seller's setup is delisted;
-- the rest take the setup's payment account. These delistings write no listing
-- event (system events allow no actor only for expiry and escalation); the
-- listing's version bump and the cards back in the ledger show the change.
UPDATE market_voucher_cards SET state='held',listing_id=NULL,version=version+1
WHERE state='listed' AND listing_id IN (
    SELECT l.id FROM market_voucher_listings l JOIN market_voucher_seller_payment p ON p.seller=l.seller
    WHERE l.active=1 AND l.currency!=p.currency);
UPDATE market_voucher_listings SET active=0,version=version+1
WHERE active=1 AND currency!=(SELECT p.currency FROM market_voucher_seller_payment p WHERE p.seller=market_voucher_listings.seller);
UPDATE market_voucher_listings SET
    method=(SELECT p.method FROM market_voucher_seller_payment p WHERE p.seller=market_voucher_listings.seller),
    instructions=(SELECT p.instructions FROM market_voucher_seller_payment p WHERE p.seller=market_voucher_listings.seller),
    qr=(SELECT p.qr FROM market_voucher_seller_payment p WHERE p.seller=market_voucher_listings.seller),
    version=version+1
WHERE active=1 AND EXISTS(
    SELECT 1 FROM market_voucher_seller_payment p WHERE p.seller=market_voucher_listings.seller
      AND (p.method!=market_voucher_listings.method OR p.instructions!=market_voucher_listings.instructions
           OR p.qr IS NOT market_voucher_listings.qr));

CREATE UNIQUE INDEX market_voucher_listing_face ON market_voucher_listings(seller,face_minor) WHERE active=1;
