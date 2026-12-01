-- A rental can now be served on the Client's own subdomain instead of a
-- fresh `rent-…` alias, so a good name is part of what the tenant rents.
-- `alias` stays the lease's unique internal handle (it still gates the entry
-- through its disabled/active public host); `host_label` is the public name
-- the tenant uses. NULL keeps the legacy alias entry for older Clients.
ALTER TABLE online_client_leases ADD COLUMN host_label TEXT COLLATE NOCASE;

-- One open lease per public name. Released leases keep their label for
-- history, so the same subdomain can be rented again.
CREATE UNIQUE INDEX online_client_lease_host_open
    ON online_client_leases(host_label)
    WHERE host_label IS NOT NULL AND released_at IS NULL;
