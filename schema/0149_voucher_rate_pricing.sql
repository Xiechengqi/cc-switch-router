-- Voucher prices follow the face value at the live USD/CNY rate. A seller sets
-- a multiplier (basis points, 10000 = the face value) instead of a fixed price;
-- the Owner bounds it. A listing outside a narrowed range is priced at the
-- nearest bound, so it stays on sale.
ALTER TABLE market_voucher_policy ADD COLUMN min_multiplier_bps INTEGER NOT NULL DEFAULT 5000
    CHECK(min_multiplier_bps BETWEEN 100 AND 100000);
ALTER TABLE market_voucher_policy ADD COLUMN max_multiplier_bps INTEGER NOT NULL DEFAULT 15000
    CHECK(max_multiplier_bps BETWEEN 100 AND 100000);

-- `price_minor` stays as the unit price when the multiplier was last set; the
-- buyer always pays the price computed when the order is placed.
ALTER TABLE market_voucher_listings ADD COLUMN multiplier_bps INTEGER NOT NULL DEFAULT 10000
    CHECK(multiplier_bps BETWEEN 100 AND 100000);

-- Orders keep the multiplier and rate their price came from (null before 0149).
ALTER TABLE market_voucher_orders ADD COLUMN multiplier_bps INTEGER
    CHECK(multiplier_bps IS NULL OR multiplier_bps BETWEEN 100 AND 100000);
ALTER TABLE market_voucher_orders ADD COLUMN fx_rate_micros INTEGER
    CHECK(fx_rate_micros IS NULL OR fx_rate_micros BETWEEN 1000000 AND 20000000);

-- A fixed price becomes the multiplier that gives the same price now, to the
-- nearest 0.01x and within the default range. CNY uses the last verified rate,
-- or the built-in 7.0 when none was ever fetched.
UPDATE market_voucher_listings SET
    multiplier_bps = MAX(5000, MIN(15000, CAST(ROUND(
        price_minor * 100.0 / (face_minor * CASE currency
            WHEN 'CNY' THEN COALESCE((SELECT rate_micros FROM market_fx_rate_cache WHERE id=1), 7000000) / 1000000.0
            ELSE 1.0 END)) AS INTEGER) * 100)),
    version = version + CASE WHEN active=1 THEN 1 ELSE 0 END;
