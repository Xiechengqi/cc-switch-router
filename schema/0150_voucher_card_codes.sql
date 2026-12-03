-- Every on-site card carries its own code from issue. The database keeps no
-- plaintext: a keyed lookup tag finds the card, and the code itself is sealed
-- with the payment key ring (bound to the card) so its holder can view it.
-- Only an unused card shows its code; listing a card replaces the code, so a
-- code seen before listing stops working once buyers can buy the card.
-- `code_revealed_at` is the first view since the code was last replaced.
ALTER TABLE market_voucher_cards ADD COLUMN code_lookup TEXT;
ALTER TABLE market_voucher_cards ADD COLUMN code_cipher TEXT;
ALTER TABLE market_voucher_cards ADD COLUMN code_nonce TEXT;
ALTER TABLE market_voucher_cards ADD COLUMN code_key_version INTEGER;
ALTER TABLE market_voucher_cards ADD COLUMN code_revealed_at TEXT;
-- Who held the card when it was redeemed. Anyone with the code may redeem an
-- unused or listed card; the redeemer can then differ from the holder.
ALTER TABLE market_voucher_cards ADD COLUMN redeemed_from TEXT REFERENCES users(id);

CREATE UNIQUE INDEX market_voucher_cards_code ON market_voucher_cards(code_lookup)
    WHERE code_lookup IS NOT NULL;
CREATE INDEX market_voucher_cards_uncoded ON market_voucher_cards(state)
    WHERE code_cipher IS NULL;
CREATE INDEX market_voucher_cards_redeemed_from ON market_voucher_cards(redeemed_from,redeemed_at)
    WHERE redeemed_from IS NOT NULL;

-- A sealed code is all or nothing, and only a card with a lookup tag has one.
CREATE TRIGGER market_voucher_card_code_insert BEFORE INSERT ON market_voucher_cards
WHEN NOT ((NEW.code_cipher IS NULL) = (NEW.code_nonce IS NULL)
      AND (NEW.code_cipher IS NULL) = (NEW.code_key_version IS NULL)
      AND (NEW.code_cipher IS NULL OR NEW.code_lookup IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'incomplete voucher code'); END;
CREATE TRIGGER market_voucher_card_code_update BEFORE UPDATE ON market_voucher_cards
WHEN NOT ((NEW.code_cipher IS NULL) = (NEW.code_nonce IS NULL)
      AND (NEW.code_cipher IS NULL) = (NEW.code_key_version IS NULL)
      AND (NEW.code_cipher IS NULL OR NEW.code_lookup IS NOT NULL)
      AND (NEW.state != 'redeemed' OR NEW.code_cipher IS NULL))
BEGIN SELECT RAISE(ABORT,'incomplete voucher code'); END;

-- Exports are now a view of unused cards' codes and change no state. Open
-- drafts from the old two-step export are returned to their holders; active
-- exports and their codes stay valid and redeemable.
INSERT INTO market_voucher_events(object_kind,object_id,action,actor,proof_id,note,created_at)
SELECT 'export',id,'expire',NULL,NULL,'retired',strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM market_voucher_exports WHERE state='draft';
UPDATE market_voucher_exports SET state='void' WHERE state='draft';
UPDATE market_voucher_cards SET state='held',export_id=NULL,code_hash=NULL,version=version+1
WHERE state='draft';

-- A seller lists cards at any number of prices: one listing per seller, face
-- and multiplier (a price tier). An order still buys from one listing.
DROP INDEX market_voucher_listing_face;
CREATE UNIQUE INDEX market_voucher_listing_tier
    ON market_voucher_listings(seller,face_minor,multiplier_bps) WHERE active=1;

-- Failed code redemptions, for per-account and per-address rate limits.
CREATE TABLE market_voucher_redeem_failures (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    ip TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX market_voucher_redeem_failures_user ON market_voucher_redeem_failures(user_id,created_at);
CREATE INDEX market_voucher_redeem_failures_ip ON market_voucher_redeem_failures(ip,created_at);

-- Viewing an unused card's code can hand its value to someone else, so the
-- first view since the code was replaced uses the holder's daily outflow
-- budget, as an activated export did. A redemption by another account moves
-- value from the holder to the redeemer: the holder's side stays on the day
-- the code was shown (so one code never counts on two days), the redeemer's
-- side is dated when it arrives.
DROP VIEW market_voucher_flow;
CREATE VIEW market_voucher_flow AS
 SELECT seller AS sender,buyer AS recipient,quantity*face_minor AS minor,
        delivered_at AS settled_at FROM market_voucher_orders WHERE state IN('awaiting_payment','paid','disputed','delivered')
 UNION ALL SELECT holder,NULL,total_minor,activated_at FROM market_voucher_exports WHERE state='active'
 UNION ALL SELECT NULL,redeemed_by,face_minor,redeemed_at FROM market_voucher_cards WHERE state='redeemed' AND export_id IS NOT NULL
 UNION ALL SELECT holder,NULL,face_minor,code_revealed_at FROM market_voucher_cards WHERE state='held' AND code_revealed_at IS NOT NULL
 UNION ALL SELECT redeemed_from,NULL,face_minor,COALESCE(code_revealed_at,redeemed_at) FROM market_voucher_cards
    WHERE state='redeemed' AND export_id IS NULL AND redeemed_from IS NOT NULL AND redeemed_from!=redeemed_by
 UNION ALL SELECT NULL,redeemed_by,face_minor,redeemed_at FROM market_voucher_cards
    WHERE state='redeemed' AND export_id IS NULL AND redeemed_from IS NOT NULL AND redeemed_from!=redeemed_by;
