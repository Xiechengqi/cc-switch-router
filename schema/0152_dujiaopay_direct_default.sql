-- DujiaoPay channels default to direct (in-site) payment.
--
-- The hosted DujiaoPay checkout sends X-Frame-Options: DENY, so it can only
-- open in a new tab. In direct mode the buyer picks a chain and token before
-- ordering and pays in a Router dialog that survives a page refresh.
--
-- Only live (non-archived) DujiaoPay channels still on 'cashier' move, and
-- only when they list at least one rail: direct mode needs one, so channels
-- without rails stay on the hosted cashier. Orders already created keep the
-- mode they were created with.
-- Bumping the version invalidates quotes issued under the old mode.
UPDATE market_payment_channel_settings
SET order_mode = 'direct',
    version = version + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE order_mode = 'cashier'
  AND json_valid(allowed_methods_json)
  AND json_array_length(allowed_methods_json) > 0
  AND channel_id IN (
      SELECT id FROM market_payment_channels
      WHERE gateway_kind = 'dujiaopay' AND archived_at IS NULL
  );
