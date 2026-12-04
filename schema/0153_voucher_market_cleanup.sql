-- Voucher market cleanup after C2C retirement (0142).
--
-- The overdue-seller check now reads market_voucher_orders directly and counts
-- only `paid` orders (a disputed order waits on a dispute handler). The view
-- stays for any other reader, without the retired C2C branches: unsettled
-- voucher payments, same columns as before.
DROP VIEW IF EXISTS market_voucher_unsettled_payments;
CREATE VIEW market_voucher_unsettled_payments AS
 SELECT seller,paid_at FROM market_voucher_orders WHERE state IN('paid','disputed');

-- Risk-event lookups by kind and object without a subject: a voucher order's
-- false-payment mark and the event that clears it (orders, dispute cases).
CREATE INDEX IF NOT EXISTS market_financial_risk_events_kind_object
    ON market_financial_risk_events(kind,object_id);

-- The market lists active listings newest first, optionally of one face value.
CREATE INDEX IF NOT EXISTS market_voucher_listings_active
    ON market_voucher_listings(id) WHERE active=1;
CREATE INDEX IF NOT EXISTS market_voucher_listings_active_face
    ON market_voucher_listings(face_minor,id) WHERE active=1;
