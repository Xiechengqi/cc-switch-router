use chrono::Utc;
use sha2::{Digest, Sha256};

use crate::db::types::Value;
use crate::db::{Connection, TransactionBehavior, params};
use crate::error::AppError;

const BASELINE_VERSION: i64 = 1;
// Frozen once released: every managed database records this file's checksum, so
// editing it makes every existing database fail startup and self-upgrade with a
// version 1 checksum mismatch. Schema changes belong in a new MIGRATIONS entry.
const BASELINE_SQL: &str = include_str!("../schema/0001_baseline.sql");
const MIGRATIONS: &[(i64, &str)] = &[
    (
        2,
        include_str!("../schema/0002_security_and_market_indexes.sql"),
    ),
    (3, include_str!("../schema/0003_share_descriptor_sync.sql")),
    (
        4,
        include_str!("../schema/0004_market_billing_integrity.sql"),
    ),
    (
        5,
        include_str!("../schema/0005_market_transaction_integrity.sql"),
    ),
    (
        6,
        include_str!("../schema/0006_share_control_reliability.sql"),
    ),
    (
        7,
        include_str!("../schema/0007_client_market_job_leases.sql"),
    ),
    (
        8,
        include_str!("../schema/0008_client_market_terminal_authorizations.sql"),
    ),
    (
        9,
        include_str!("../schema/0009_share_market_price_changes.sql"),
    ),
    (
        10,
        include_str!("../schema/0010_share_market_reconciliation_cursor.sql"),
    ),
    (
        11,
        include_str!("../schema/0011_installation_upgrade_tasks.sql"),
    ),
    (
        12,
        include_str!("../schema/0012_share_request_log_recovery_cursors.sql"),
    ),
    (
        13,
        include_str!("../schema/0013_drop_client_market_recovery.sql"),
    ),
    (14, include_str!("../schema/0014_share_remote_policy.sql")),
    (15, include_str!("../schema/0015_notification_channels.sql")),
    (
        16,
        include_str!("../schema/0016_user_notification_channel_checks.sql"),
    ),
    (
        17,
        include_str!("../schema/0017_telegram_failure_diagnostics.sql"),
    ),
    (
        18,
        include_str!("../schema/0018_single_delivery_channel.sql"),
    ),
    (
        19,
        include_str!("../schema/0019_retire_legacy_token_market.sql"),
    ),
    (
        20,
        include_str!("../schema/0020_share_free_access_policy.sql"),
    ),
    (
        21,
        include_str!("../schema/0021_physically_retire_legacy_token_market.sql"),
    ),
    (
        22,
        include_str!("../schema/0022_client_market_subscription_subdomain.sql"),
    ),
    (
        23,
        include_str!("../schema/0023_share_market_rent_contract.sql"),
    ),
    (
        24,
        include_str!("../schema/0024_share_market_contract_integrity.sql"),
    ),
    (
        25,
        include_str!("../schema/0025_share_market_completion.sql"),
    ),
    (26, include_str!("../schema/0026_share_market_all_apps.sql")),
    (
        27,
        include_str!("../schema/0027_share_model_health_slots.sql"),
    ),
    (
        28,
        include_str!("../schema/0028_share_model_health_evidence.sql"),
    ),
    (
        29,
        include_str!("../schema/0029_installation_online_days.sql"),
    ),
    (30, include_str!("../schema/0030_user_model_routing.sql")),
    (
        31,
        include_str!("../schema/0031_user_model_routing_wildcard.sql"),
    ),
    (
        32,
        include_str!("../schema/0032_grok_media_policy_and_request_kinds.sql"),
    ),
    (
        33,
        include_str!("../schema/0033_request_usage_semantics.sql"),
    ),
    (
        34,
        include_str!("../schema/0034_share_market_seat_trial.sql"),
    ),
    (35, include_str!("../schema/0035_share_client_bans.sql")),
    (
        36,
        include_str!("../schema/0036_installation_upgrade_diagnostics.sql"),
    ),
    (
        37,
        include_str!("../schema/0037_binance_auto_settlement.sql"),
    ),
    (
        38,
        include_str!("../schema/0038_bark_notification_channels.sql"),
    ),
    (39, include_str!("../schema/0039_model_price_catalog.sql")),
    (
        40,
        include_str!("../schema/0040_share_request_error_snapshots.sql"),
    ),
    (
        41,
        include_str!("../schema/0041_binance_settlement_hardening.sql"),
    ),
    (
        42,
        include_str!("../schema/0042_user_notification_history.sql"),
    ),
    (
        43,
        include_str!("../schema/0043_share_requested_model_blocks.sql"),
    ),
    (
        44,
        include_str!("../schema/0044_share_request_error_source.sql"),
    ),
    (
        45,
        include_str!("../schema/0045_share_recent_errors_authenticated_llm_only.sql"),
    ),
    (
        46,
        include_str!("../schema/0046_binance_receipt_history.sql"),
    ),
    (
        47,
        include_str!("../schema/0047_binance_api_managed_uid.sql"),
    ),
    (48, include_str!("../schema/0048_binance_api_key_only.sql")),
    (
        49,
        include_str!("../schema/0049_market_prepaid_funding.sql"),
    ),
    (
        50,
        include_str!("../schema/0050_market_funding_runway_alerts.sql"),
    ),
    (
        51,
        include_str!("../schema/0051_market_recurring_billing.sql"),
    ),
    (
        52,
        include_str!("../schema/0052_market_provider_registry.sql"),
    ),
    (
        53,
        include_str!("../schema/0053_market_platform_wallet.sql"),
    ),
    (
        54,
        include_str!("../schema/0054_market_platform_contracts.sql"),
    ),
    (55, include_str!("../schema/0055_market_fx_rate.sql")),
    (
        56,
        include_str!("../schema/0056_market_dujiaopay_callback.sql"),
    ),
    (
        57,
        include_str!("../schema/0057_market_payment_channel_lifecycle.sql"),
    ),
    (
        58,
        include_str!("../schema/0058_market_platform_delivery.sql"),
    ),
    (
        59,
        include_str!("../schema/0059_market_platform_health_fence.sql"),
    ),
    (
        60,
        include_str!("../schema/0060_market_service_disputes.sql"),
    ),
    (
        61,
        include_str!("../schema/0061_market_wallet_service_priority.sql"),
    ),
    (
        62,
        include_str!("../schema/0062_market_wallet_cutover_approval.sql"),
    ),
    (
        63,
        include_str!("../schema/0063_market_finance_emergency_pause.sql"),
    ),
    (
        64,
        include_str!("../schema/0064_market_topup_recovery_evidence.sql"),
    ),
    (
        65,
        include_str!("../schema/0065_market_topup_auto_close.sql"),
    ),
    (
        66,
        include_str!("../schema/0066_market_topup_buyer_abandon.sql"),
    ),
    (
        67,
        include_str!("../schema/0067_market_topup_gateway_observations.sql"),
    ),
    (
        68,
        include_str!("../schema/0068_market_topup_check_progress.sql"),
    ),
    (69, include_str!("../schema/0069_market_topup_state_v2.sql")),
    (
        70,
        include_str!("../schema/0070_market_channel_rollout_settings.sql"),
    ),
    (71, include_str!("../schema/0071_market_notifications.sql")),
    (72, include_str!("../schema/0072_market_earning_holds.sql")),
    (73, include_str!("../schema/0073_market_owner_actions.sql")),
    (74, include_str!("../schema/0074_market_payout_v2.sql")),
    (75, include_str!("../schema/0075_market_wallet_policy.sql")),
    (
        76,
        include_str!("../schema/0076_market_provider_commission.sql"),
    ),
    (
        77,
        include_str!("../schema/0077_market_earning_wallet_conversion.sql"),
    ),
    (78, include_str!("../schema/0078_market_c2c.sql")),
    (
        79,
        include_str!("../schema/0079_market_automatic_earnings.sql"),
    ),
    (
        80,
        include_str!("../schema/0080_market_c2c_description.sql"),
    ),
    (
        81,
        include_str!("../schema/0081_email_session_verification.sql"),
    ),
    (
        82,
        include_str!("../schema/0082_market_topup_mode_isolation.sql"),
    ),
    (83, include_str!("../schema/0083_market_c2c_acceptance.sql")),
    (
        84,
        include_str!("../schema/0084_market_c2c_auto_accept.sql"),
    ),
    (
        85,
        include_str!("../schema/0085_market_session_authorization.sql"),
    ),
    (
        86,
        include_str!("../schema/0086_market_notification_deliveries.sql"),
    ),
    (
        87,
        include_str!("../schema/0087_market_provider_contacts.sql"),
    ),
    (
        88,
        include_str!("../schema/0088_account_quota_projection.sql"),
    ),
    (
        89,
        include_str!("../schema/0089_market_suspension_notifications.sql"),
    ),
    (90, include_str!("../schema/0090_user_passwords.sql")),
    (
        91,
        include_str!("../schema/0091_market_notification_safety.sql"),
    ),
    (
        92,
        include_str!("../schema/0092_market_client_trial_policy.sql"),
    ),
    (93, include_str!("../schema/0093_market_share_trials.sql")),
    (94, include_str!("../schema/0094_user_home_entry.sql")),
    (
        95,
        include_str!("../schema/0095_client_market_termination.sql"),
    ),
    (
        96,
        include_str!("../schema/0096_client_market_trial_resets.sql"),
    ),
    (97, include_str!("../schema/0097_notification_center.sql")),
    (
        98,
        include_str!("../schema/0098_client_termination_workbench.sql"),
    ),
    (
        99,
        include_str!("../schema/0099_client_market_rental_audit.sql"),
    ),
    (
        100,
        include_str!("../schema/0100_market_payment_single_active_method.sql"),
    ),
    (101, include_str!("../schema/0101_share_value_quotas.sql")),
    (
        102,
        include_str!("../schema/0102_retire_dashboard_ux_telemetry.sql"),
    ),
    (
        103,
        include_str!("../schema/0103_share_market_value_quota.sql"),
    ),
    (
        104,
        include_str!("../schema/0104_share_market_value_trials.sql"),
    ),
    (
        105,
        include_str!("../schema/0105_client_rental_buyer_history.sql"),
    ),
    (
        106,
        include_str!("../schema/0106_value_tariff_delivery.sql"),
    ),
    (
        107,
        include_str!("../schema/0107_share_market_termination.sql"),
    ),
    (
        108,
        include_str!("../schema/0108_share_control_recovery.sql"),
    ),
    (
        109,
        include_str!("../schema/0109_share_live_model_health.sql"),
    ),
    (
        110,
        include_str!("../schema/0110_user_model_route_candidates.sql"),
    ),
    (
        111,
        include_str!("../schema/0111_universal_value_resources.sql"),
    ),
    (
        112,
        include_str!("../schema/0112_quota_unit_conversions.sql"),
    ),
    (
        113,
        include_str!("../schema/0113_share_value_owner_prices.sql"),
    ),
    (
        114,
        include_str!("../schema/0114_router_browser_session_isolation.sql"),
    ),
    (
        115,
        include_str!("../schema/0115_financial_request_security.sql"),
    ),
    (116, include_str!("../schema/0116_wallet_risk_recovery.sql")),
    (
        117,
        include_str!("../schema/0117_share_capability_policy.sql"),
    ),
    (118, include_str!("../schema/0118_ultrafast_pricing.sql")),
    (
        119,
        include_str!("../schema/0119_grant_capability_contract.sql"),
    ),
    (
        120,
        include_str!("../schema/0120_client_binary_preparation.sql"),
    ),
    (
        121,
        include_str!("../schema/0121_wallet_password_confirmation_pending_transfers.sql"),
    ),
    (
        122,
        include_str!("../schema/0122_share_trial_only_seat_termination.sql"),
    ),
    (
        123,
        include_str!("../schema/0123_trial_conversion_cursor_repair.sql"),
    ),
    (124, include_str!("../schema/0124_client_host_health.sql")),
    (
        125,
        include_str!("../schema/0125_client_host_health_bootstrap.sql"),
    ),
    (
        126,
        include_str!("../schema/0126_client_host_health_calendar.sql"),
    ),
    (
        127,
        include_str!("../schema/0127_online_client_leasing.sql"),
    ),
    (
        128,
        include_str!("../schema/0128_client_workspace_delivery.sql"),
    ),
    (
        129,
        include_str!("../schema/0129_client_rental_management.sql"),
    ),
    (
        130,
        include_str!("../schema/0130_online_client_supply_availability.sql"),
    ),
    (
        131,
        include_str!("../schema/0131_client_market_seller_controls.sql"),
    ),
    (
        132,
        include_str!("../schema/0132_client_identity_and_offline_unlisting.sql"),
    ),
    (
        133,
        include_str!("../schema/0133_share_market_rental_audit.sql"),
    ),
    (
        134,
        include_str!("../schema/0134_client_listing_trial_hours.sql"),
    ),
    (
        135,
        include_str!("../schema/0135_share_service_terminal.sql"),
    ),
    (
        136,
        include_str!("../schema/0136_share_value_quota_breakdown.sql"),
    ),
    (
        137,
        include_str!("../schema/0137_model_hub_agent_policy.sql"),
    ),
    (138, include_str!("../schema/0138_agent_capture_audit.sql")),
    (
        139,
        include_str!("../schema/0139_model_hub_agent_layers.sql"),
    ),
    (140, include_str!("../schema/0140_market_vouchers.sql")),
    (
        141,
        include_str!("../schema/0141_model_hub_agent_route_default.sql"),
    ),
    (
        C2C_RETIREMENT_VERSION,
        include_str!("../schema/0142_retire_c2c.sql"),
    ),
    (143, include_str!("../schema/0143_gemini_ingress.sql")),
    (
        144,
        include_str!("../schema/0144_installation_process_operations.sql"),
    ),
    (
        145,
        include_str!("../schema/0145_client_subdomain_change.sql"),
    ),
    (
        146,
        include_str!("../schema/0146_client_lease_physical_host.sql"),
    ),
    (
        147,
        include_str!("../schema/0147_share_request_log_agent_key.sql"),
    ),
    (
        148,
        include_str!("../schema/0148_voucher_seller_payment.sql"),
    ),
    (149, include_str!("../schema/0149_voucher_rate_pricing.sql")),
    (150, include_str!("../schema/0150_voucher_card_codes.sql")),
    (151, include_str!("../schema/0151_binance_pay.sql")),
    (
        152,
        include_str!("../schema/0152_dujiaopay_direct_default.sql"),
    ),
    (
        153,
        include_str!("../schema/0153_voucher_market_cleanup.sql"),
    ),
    (
        154,
        include_str!("../schema/0154_request_moderation.sql"),
    ),
];

pub fn apply(conn: &Connection) -> Result<(), AppError> {
    if !has_migration_table(conn)? {
        reject_nonempty_unmanaged_database(conn)?;
        install_baseline(conn, &migration_checksum(BASELINE_SQL))?;
    }
    let applied_versions = validate_migration_history(conn)?;
    apply_pending_migrations(conn, applied_versions)?;
    Ok(())
}

pub fn check_compatibility(conn: &Connection) -> Result<(), AppError> {
    if !has_migration_table(conn)? {
        return reject_nonempty_unmanaged_database(conn);
    }
    let applied_versions = validate_migration_history(conn)?;
    if applied_versions >= LEGACY_TOKEN_MARKET_RETIREMENT_VERSION as usize
        && applied_versions < LEGACY_TOKEN_MARKET_PHYSICAL_RETIREMENT_VERSION as usize
    {
        validate_legacy_token_market_archive(conn)?;
    }
    Ok(())
}

fn has_migration_table(conn: &Connection) -> Result<bool, AppError> {
    let table_count = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
             WHERE type = 'table' AND name = 'schema_migrations'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|error| AppError::Internal(format!("inspect database schema failed: {error}")))?;
    Ok(table_count != 0)
}

fn validate_migration_history(conn: &Connection) -> Result<usize, AppError> {
    let mut statement = conn
        .prepare("SELECT version, checksum FROM schema_migrations ORDER BY version")
        .map_err(|error| {
            AppError::Internal(format!("prepare schema migration check failed: {error}"))
        })?;
    let migrations = statement
        .query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| AppError::Internal(format!("query schema migrations failed: {error}")))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| {
            AppError::Internal(format!("read schema migration row failed: {error}"))
        })?;

    if migrations.is_empty() {
        return Err(AppError::Internal(
            "schema_migrations is empty; partial or legacy databases are unsupported".into(),
        ));
    }
    let known = std::iter::once((BASELINE_VERSION, BASELINE_SQL))
        .chain(MIGRATIONS.iter().copied())
        .collect::<Vec<_>>();
    if migrations.len() > known.len() {
        return Err(AppError::Internal(format!(
            "database schema version {} is newer than this binary supports",
            migrations.last().map(|row| row.0).unwrap_or_default()
        )));
    }
    for ((recorded_version, recorded_checksum), (expected_version, sql)) in
        migrations.iter().zip(known.iter())
    {
        if recorded_version != expected_version {
            return Err(AppError::Internal(format!(
                "unsupported database migration history: expected version {expected_version}, found {recorded_version}"
            )));
        }
        let expected_checksum = migration_checksum(sql);
        if recorded_checksum != &expected_checksum {
            return Err(AppError::Internal(format!(
                "database migration {recorded_version} checksum mismatch: expected {expected_checksum}, found {recorded_checksum}"
            )));
        }
    }
    Ok(migrations.len())
}

fn apply_pending_migrations(conn: &Connection, applied_versions: usize) -> Result<(), AppError> {
    for (version, sql) in MIGRATIONS
        .iter()
        .copied()
        .skip(applied_versions.saturating_sub(1))
    {
        let transaction = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| {
                AppError::Internal(format!(
                    "begin database migration {version} failed: {error}"
                ))
            })?;
        if version == LEGACY_TOKEN_MARKET_PHYSICAL_RETIREMENT_VERSION {
            validate_legacy_token_market_archive(&transaction)?;
        }
        if version == C2C_RETIREMENT_VERSION {
            validate_c2c_retirement(&transaction)?;
        }
        transaction.execute_batch(sql).map_err(|error| {
            AppError::Internal(format!(
                "apply database migration {version} failed: {error}"
            ))
        })?;
        if version == 19 {
            populate_legacy_token_market_archive_checksums(&transaction)?;
            ensure_legacy_token_market_archive_is_read_only(&transaction)?;
        }
        transaction
            .execute(
                "INSERT INTO schema_migrations (version, checksum, applied_at) VALUES (?1, ?2, ?3)",
                params![version, migration_checksum(sql), Utc::now().to_rfc3339()],
            )
            .map_err(|error| {
                AppError::Internal(format!(
                    "record database migration {version} failed: {error}"
                ))
            })?;
        transaction.commit().map_err(|error| {
            AppError::Internal(format!(
                "commit database migration {version} failed: {error}"
            ))
        })?;
    }
    Ok(())
}

const C2C_RETIREMENT_VERSION: i64 = 142;

/// Removing C2C must never strand reserved credit or an open adjudication.
/// Operators finish or cancel such orders on the previous release first.
fn validate_c2c_retirement(conn: &Connection) -> Result<(), AppError> {
    let (orders, reviews, cases): (i64, i64, i64) = conn
        .query_row(
            "SELECT
               (SELECT COUNT(*) FROM market_c2c_orders
                WHERE status IN ('awaiting_seller','awaiting_payment','paid','disputed')),
               (SELECT COUNT(*) FROM market_c2c_payment_reviews WHERE resolved_at IS NULL),
               (SELECT COUNT(*) FROM market_finance_reconciliation_cases
                WHERE status='open' AND code IN ('c2c_evidence_mismatch','c2c_orphan_journal'))",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|error| AppError::Internal(format!("check C2C retirement failed: {error}")))?;
    if orders + reviews + cases > 0 {
        return Err(AppError::Internal(format!(
            "C2C retirement (migration {C2C_RETIREMENT_VERSION}) needs every C2C order settled first: \
             {orders} unfinished order(s), {reviews} open payment review(s), {cases} open C2C \
             reconciliation case(s). Finish them on the previous release, then upgrade."
        )));
    }
    Ok(())
}

const LEGACY_TOKEN_MARKET_RETIREMENT_VERSION: i64 = 19;
const LEGACY_TOKEN_MARKET_PHYSICAL_RETIREMENT_VERSION: i64 = 21;
const LEGACY_TOKEN_MARKET_ARCHIVES: &[(&str, &str)] = &[
    ("router_markets", "legacy_token_market_router_markets"),
    (
        "public_hosts(kind=market)",
        "legacy_token_market_public_hosts",
    ),
    (
        "market_notification_emails",
        "legacy_token_market_notification_emails",
    ),
    ("market_request_logs", "legacy_token_market_request_logs"),
    (
        "market_disabled_shares",
        "legacy_token_market_disabled_shares",
    ),
    (
        "market_share_model_failure_state",
        "legacy_token_market_share_model_failure_state",
    ),
    (
        "market_share_runtime_states",
        "legacy_token_market_share_runtime_states",
    ),
];
const LEGACY_TOKEN_MARKET_READ_ONLY_TABLES: &[(&str, &str, bool)] = &[
    (
        "router_markets",
        "legacy_token_market_router_markets_read_only",
        true,
    ),
    (
        "market_notification_emails",
        "legacy_token_market_notification_emails_read_only",
        true,
    ),
    (
        "market_request_logs",
        "legacy_token_market_request_logs_read_only",
        true,
    ),
    (
        "market_disabled_shares",
        "legacy_token_market_disabled_shares_read_only",
        true,
    ),
    (
        "market_share_model_failure_state",
        "legacy_token_market_model_failure_read_only",
        true,
    ),
    (
        "market_share_runtime_states",
        "legacy_token_market_runtime_states_read_only",
        true,
    ),
    (
        "legacy_token_market_router_markets",
        "legacy_token_market_archive_router_markets_read_only",
        false,
    ),
    (
        "legacy_token_market_public_hosts",
        "legacy_token_market_archive_public_hosts_read_only",
        false,
    ),
    (
        "legacy_token_market_notification_emails",
        "legacy_token_market_archive_notification_emails_read_only",
        false,
    ),
    (
        "legacy_token_market_request_logs",
        "legacy_token_market_archive_request_logs_read_only",
        false,
    ),
    (
        "legacy_token_market_disabled_shares",
        "legacy_token_market_archive_disabled_shares_read_only",
        false,
    ),
    (
        "legacy_token_market_share_model_failure_state",
        "legacy_token_market_archive_model_failure_read_only",
        false,
    ),
    (
        "legacy_token_market_share_runtime_states",
        "legacy_token_market_archive_runtime_states_read_only",
        false,
    ),
    (
        "legacy_token_market_archive_manifest",
        "legacy_token_market_archive_manifest_read_only",
        true,
    ),
];

/// Fill the migration manifest with a deterministic SHA-256 over the archived
/// source columns.  SQLite does not provide a portable SHA-256 function, so we
/// compute it in the Rust migration transaction.  The synthetic `archived_at`
/// column is intentionally excluded: timestamps must not change the checksum.
fn populate_legacy_token_market_archive_checksums(conn: &Connection) -> Result<(), AppError> {
    for (_, archive_table) in LEGACY_TOKEN_MARKET_ARCHIVES {
        let (row_count, checksum) = legacy_token_market_archive_fingerprint(conn, archive_table)?;
        let expected_count = conn
            .query_row(
                "SELECT row_count FROM legacy_token_market_archive_manifest WHERE archive_table = ?1",
                params![archive_table],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|error| {
                AppError::Internal(format!(
                    "read legacy Token Market archive manifest for {archive_table} failed: {error}"
                ))
            })?;
        if expected_count != row_count {
            return Err(AppError::Internal(format!(
                "legacy Token Market archive row count mismatch for {archive_table}: manifest {expected_count}, observed {row_count}"
            )));
        }
        conn.execute(
            "UPDATE legacy_token_market_archive_manifest
                SET checksum = ?1,
                    notes = CASE
                        WHEN instr(COALESCE(notes, ''), 'checksum=sha256-v1') = 0
                        THEN COALESCE(notes, '') || '; checksum=sha256-v1'
                        ELSE notes
                    END
              WHERE archive_table = ?2",
            params![checksum, archive_table],
        )
        .map_err(|error| {
            AppError::Internal(format!(
                "write legacy Token Market archive checksum for {archive_table} failed: {error}"
            ))
        })?;
    }
    Ok(())
}

fn ensure_legacy_token_market_archive_is_read_only(conn: &Connection) -> Result<(), AppError> {
    for (table, trigger_base, insert_has_suffix) in LEGACY_TOKEN_MARKET_READ_ONLY_TABLES {
        for (operation, suffix) in [
            ("INSERT", "insert"),
            ("UPDATE", "update"),
            ("DELETE", "delete"),
        ] {
            let trigger_name = if operation == "INSERT" && !*insert_has_suffix {
                (*trigger_base).to_string()
            } else {
                format!("{trigger_base}_{suffix}")
            };
            conn.execute_batch(&format!(
                "CREATE TRIGGER IF NOT EXISTS \"{trigger_name}\"
                     BEFORE {operation} ON \"{table}\"
                     BEGIN SELECT RAISE(ABORT, 'legacy Token Market archive is read-only'); END;"
            ))
            .map_err(|error| {
                AppError::Internal(format!(
                    "lock legacy Token Market table {table} failed: {error}"
                ))
            })?;
        }
    }
    Ok(())
}

fn validate_legacy_token_market_archive(conn: &Connection) -> Result<(), AppError> {
    let manifest_rows = conn
        .query_row(
            "SELECT COUNT(*) FROM legacy_token_market_archive_manifest",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|error| {
            AppError::Internal(format!(
                "count legacy Token Market archive manifest failed: {error}"
            ))
        })?;
    if manifest_rows != LEGACY_TOKEN_MARKET_ARCHIVES.len() as i64 {
        return Err(AppError::Internal(format!(
            "legacy Token Market archive manifest row count mismatch: expected {}, found {manifest_rows}",
            LEGACY_TOKEN_MARKET_ARCHIVES.len()
        )));
    }

    for (source_table, archive_table) in LEGACY_TOKEN_MARKET_ARCHIVES {
        let manifest = conn
            .query_row(
                "SELECT source_table, row_count, checksum, notes
                   FROM legacy_token_market_archive_manifest
                  WHERE archive_table = ?1",
                params![archive_table],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                    ))
                },
            )
            .map_err(|error| {
                AppError::Internal(format!(
                    "read legacy Token Market archive manifest for {archive_table} failed: {error}"
                ))
            })?;
        let (observed_count, observed_checksum) =
            legacy_token_market_archive_fingerprint(conn, archive_table)?;
        if manifest.0 != *source_table
            || manifest.1 != observed_count
            || manifest.2 != observed_checksum
            || !manifest
                .3
                .as_deref()
                .is_some_and(|notes| notes.contains("checksum=sha256-v1"))
        {
            return Err(AppError::Internal(format!(
                "legacy Token Market archive verification failed for {archive_table}"
            )));
        }
    }
    Ok(())
}

fn legacy_token_market_archive_fingerprint(
    conn: &Connection,
    archive_table: &str,
) -> Result<(i64, String), AppError> {
    let quoted_table = format!("\"{}\"", archive_table.replace('"', "\"\""));
    let column_count = conn
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM pragma_table_info('{}')",
                archive_table.replace('\'', "''")
            ),
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|error| {
            AppError::Internal(format!(
                "inspect legacy Token Market archive {archive_table} failed: {error}"
            ))
        })?;
    if column_count < 1 {
        return Err(AppError::Internal(format!(
            "legacy Token Market archive {archive_table} has no source columns"
        )));
    }
    let source_column_count = usize::try_from(column_count - 1).map_err(|_| {
        AppError::Internal(format!(
            "invalid legacy Token Market archive column count for {archive_table}"
        ))
    })?;
    let mut statement = conn
        .prepare(&format!("SELECT * FROM {quoted_table}"))
        .map_err(|error| {
            AppError::Internal(format!(
                "prepare legacy Token Market archive {archive_table} failed: {error}"
            ))
        })?;
    let rows = statement
        .query_map([], |row| {
            let mut encoded = Vec::new();
            for index in 0..source_column_count {
                let value: Value = row.get(index)?;
                append_archive_value(&mut encoded, &value);
            }
            Ok(encoded)
        })
        .map_err(|error| {
            AppError::Internal(format!(
                "read legacy Token Market archive {archive_table} failed: {error}"
            ))
        })?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| {
            AppError::Internal(format!(
                "decode legacy Token Market archive {archive_table} failed: {error}"
            ))
        })?;
    let row_count = i64::try_from(rows.len()).map_err(|_| {
        AppError::Internal(format!(
            "legacy Token Market archive {archive_table} row count overflow"
        ))
    })?;
    let mut rows = rows;
    rows.sort();
    let mut hasher = Sha256::new();
    hasher.update(b"tokenswitch-router:legacy-token-market-archive:v1\0");
    hasher.update(archive_table.as_bytes());
    hasher.update([0]);
    for encoded in rows {
        hasher.update((encoded.len() as u64).to_le_bytes());
        hasher.update(&encoded);
    }
    Ok((row_count, hex::encode(hasher.finalize())))
}

fn append_archive_value(buffer: &mut Vec<u8>, value: &Value) {
    match value {
        Value::Null => buffer.push(0),
        Value::Integer(number) => {
            buffer.push(1);
            buffer.extend_from_slice(&number.to_le_bytes());
        }
        Value::Real(number) => {
            buffer.push(2);
            buffer.extend_from_slice(&number.to_bits().to_le_bytes());
        }
        Value::Text(text) => {
            buffer.push(3);
            buffer.extend_from_slice(&(text.len() as u64).to_le_bytes());
            buffer.extend_from_slice(text.as_bytes());
        }
        Value::Blob(bytes) => {
            buffer.push(4);
            buffer.extend_from_slice(&(bytes.len() as u64).to_le_bytes());
            buffer.extend_from_slice(bytes);
        }
    }
}

fn reject_nonempty_unmanaged_database(conn: &Connection) -> Result<(), AppError> {
    let table_count = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master
             WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|error| AppError::Internal(format!("inspect existing tables failed: {error}")))?;
    if table_count == 0 {
        return Ok(());
    }
    Err(AppError::Internal(
        "database is not empty and has no migration metadata; legacy database migration is unsupported"
            .into(),
    ))
}

fn install_baseline(conn: &Connection, checksum: &str) -> Result<(), AppError> {
    let transaction = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| AppError::Internal(format!("begin baseline migration failed: {error}")))?;
    transaction
        .execute_batch(
            "CREATE TABLE schema_migrations (
                version INTEGER PRIMARY KEY,
                checksum TEXT NOT NULL,
                applied_at TEXT NOT NULL
            );",
        )
        .map_err(|error| {
            AppError::Internal(format!("create schema migration table failed: {error}"))
        })?;
    transaction
        .execute_batch(BASELINE_SQL)
        .map_err(|error| AppError::Internal(format!("apply database baseline failed: {error}")))?;
    transaction
        .execute(
            "INSERT INTO schema_migrations (version, checksum, applied_at) VALUES (?1, ?2, ?3)",
            params![BASELINE_VERSION, checksum, Utc::now().to_rfc3339()],
        )
        .map_err(|error| AppError::Internal(format!("record database baseline failed: {error}")))?;
    transaction
        .commit()
        .map_err(|error| AppError::Internal(format!("commit database baseline failed: {error}")))
}

fn migration_checksum(sql: &str) -> String {
    hex::encode(Sha256::digest(sql.as_bytes()))
}

#[cfg(test)]
mod tests {

    #[test]
    fn fresh_client_market_uses_online_supply_and_has_no_ssh_operations() {
        let conn = memory_connection();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        let count = |sql| conn.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
        assert_eq!(count("SELECT count(*) FROM online_client_supply"), 0);
        assert_eq!(count("SELECT count(*) FROM online_client_operations"), 0);
        assert_eq!(count("SELECT count(*) FROM sqlite_schema WHERE name IN (
            'client_market_legacy_retirements','client_market_legacy_drainable_hosts',
            'client_market_legacy_retirement_on_delete','client_host_agents','client_host_agent_bootstraps',
            'client_binary_preparations','client_market_provider_terminal_authorizations',
            'client_market_host_import_jobs','subdomain_reservations','router_ssh_hosts','client_market_subscriptions',
            'client_market_batches','client_market_allocation_quotes','provisioning_jobs')"), 0);
    }

    #[test]
    fn migration_148_takes_each_sellers_payment_from_a_live_listing() {
        let conn = memory_connection();
        install_schema_through(&conn, 147);
        let at = "2026-12-01T00:00:00Z";
        for user in ["s1", "s2"] {
            conn.execute(
                "INSERT INTO users(id,email_normalized,created_at,last_login_at) VALUES(?1,?1,?2,?2)",
                params![user, at],
            )
            .unwrap();
        }
        // s1: two live $1 listings (the older is a duplicate), a live $10
        // listing, and a newer CNY listing already taken down. s2 has only a
        // taken-down listing.
        for (id, seller, face, currency, method, active) in [
            ("L1", "s1", 100, "USD", "Old bank", 1),
            ("L2", "s1", 1000, "USD", "Old bank", 1),
            ("L3", "s1", 100, "USD", "Bank", 1),
            ("L4", "s1", 1000, "CNY", "Alipay", 0),
            ("L5", "s2", 100, "CNY", "WeChat", 0),
        ] {
            conn.execute(
                "INSERT INTO market_voucher_listings(id,seller,face_minor,currency,price_minor,method,instructions,qr,active,version,created_at)
                 VALUES(?1,?2,?3,?4,100,?5,'account',NULL,?6,1,?7)",
                params![id, seller, face, currency, method, active, at],
            )
            .unwrap();
        }
        upgrade_schema_through(&conn, 148);
        let setup = |seller: &str| {
            conn.query_row(
                "SELECT currency,method FROM market_voucher_seller_payment WHERE seller=?1",
                params![seller],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .unwrap()
        };
        assert_eq!(setup("s1"), ("USD".into(), "Bank".into()));
        assert_eq!(setup("s2"), ("CNY".into(), "WeChat".into()));
        let listing = |id: &str| {
            conn.query_row(
                "SELECT active,method,version FROM market_voucher_listings WHERE id=?1",
                params![id],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                },
            )
            .unwrap()
        };
        assert_eq!(
            listing("L1"),
            (0, "Old bank".into(), 2),
            "older duplicate delisted"
        );
        assert_eq!(
            listing("L2"),
            (1, "Bank".into(), 2),
            "live listing takes the setup"
        );
        assert_eq!(
            listing("L3"),
            (1, "Bank".into(), 1),
            "the source listing is unchanged"
        );
        assert!(
            conn.execute(
                "INSERT INTO market_voucher_listings(id,seller,face_minor,currency,price_minor,method,instructions,qr,active,version,created_at)
                 VALUES('L6','s1',100,'USD',100,'Bank','account',NULL,1,1,?1)",
                params![at],
            )
            .is_err(),
            "one live listing per seller and face"
        );
    }

    #[test]
    fn migration_149_turns_fixed_prices_into_multipliers() {
        let conn = memory_connection();
        install_schema_through(&conn, 148);
        let at = "2026-12-02T00:00:00Z";
        conn.execute(
            "INSERT INTO users(id,email_normalized,created_at,last_login_at) VALUES('s1','s1',?1,?1)",
            params![at],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_fx_rate_cache(id,rate_micros,source_timestamp,fetched_at) VALUES(1,7200000,0,0)",
            [],
        )
        .unwrap();
        // $10 at 9.00 (0.9x), $1 at 7.92 yuan (1.1x at 7.2), $100 at $1
        // (below the range) and a delisted $1 at 30 yuan (above it).
        for (id, face, currency, price, active) in [
            ("L1", 1000, "USD", 900, 1),
            ("L2", 100, "CNY", 792, 1),
            ("L3", 10000, "USD", 100, 1),
            ("L4", 100, "CNY", 3000, 0),
        ] {
            conn.execute(
                "INSERT INTO market_voucher_listings(id,seller,face_minor,currency,price_minor,method,instructions,qr,active,version,created_at)
                 VALUES(?1,'s1',?2,?3,?4,'Bank','account',NULL,?5,1,?6)",
                params![id, face, currency, price, active, at],
            )
            .unwrap();
        }
        upgrade_schema_through(&conn, 149);
        let listing = |id: &str| {
            conn.query_row(
                "SELECT multiplier_bps,version FROM market_voucher_listings WHERE id=?1",
                params![id],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
            )
            .unwrap()
        };
        assert_eq!(listing("L1"), (9000, 2));
        assert_eq!(listing("L2"), (11000, 2));
        assert_eq!(listing("L3"), (5000, 2), "clamped to the lowest bound");
        assert_eq!(listing("L4"), (15000, 1), "inactive keeps its version");
        assert_eq!(
            conn.query_row(
                "SELECT min_multiplier_bps,max_multiplier_bps FROM market_voucher_policy WHERE id=1",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
            )
            .unwrap(),
            (5000, 15000)
        );
    }

    #[test]
    fn migration_125_does_not_modify_rental_or_existing_monitor_identity() {
        let conn = memory_connection();
        install_schema_through(&conn, 124);
        conn.execute("INSERT INTO router_ssh_hosts(id,ip,port,host_owner_email,status,created_at,updated_at) VALUES('rented','192.0.2.45',22,'owner@example.test','onboarding','2026-01-01','2026-01-01')",[]).unwrap();
        conn.execute(
            "UPDATE router_ssh_hosts SET status='allocated',installation_id='lease' WHERE id='rented'",
            [],
        )
        .unwrap();
        assert_eq!(conn.execute("UPDATE client_host_agents SET legacy=1,public_key='unchanged',first_due_at=1000,key_generation=2,operation_sequence=8 WHERE host_id='rented'",[]).unwrap(), 1);
        conn.execute("INSERT INTO client_market_subscriptions(installation_id,host_id,provider_id,host_owner_email,client_user_id,client_owner_email,status,offer_revision,created_at,updated_at) VALUES('lease','rented','provider','owner@example.test','buyer','buyer@example.test','active',7,'2026-01-01','2026-01-01')", []).unwrap();
        conn.execute_batch(MIGRATIONS.iter().find(|(v, _)| *v == 125).unwrap().1)
            .unwrap();
        let actual:(String,String,String,i64,i64,i64,String,i64)=conn.query_row("SELECT h.status,h.installation_id,a.public_key,a.first_due_at,a.key_generation,a.operation_sequence,s.status,s.offer_revision FROM router_ssh_hosts h JOIN client_host_agents a ON a.host_id=h.id JOIN client_market_subscriptions s ON s.installation_id=h.installation_id WHERE h.id='rented'",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?))).unwrap();
        assert_eq!(
            actual,
            (
                "allocated".into(),
                "lease".into(),
                "unchanged".into(),
                1000,
                2,
                8,
                "active".into(),
                7
            )
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM client_host_agent_bootstraps",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
    }

    #[test]
    fn migration_124_preserves_existing_host_and_rental_facts() {
        let conn = memory_connection();
        install_schema_through(&conn, 123);
        conn.execute("INSERT INTO router_ssh_hosts(id,ip,port,host_owner_email,status,installation_id,created_at,updated_at)
            VALUES('prior','192.0.2.10',22,'provider@example.test','allocated','prior-client','2026-01-01','2026-01-01')",[]).unwrap();
        conn.execute("INSERT INTO client_market_subscriptions(installation_id,host_id,provider_id,host_owner_email,client_user_id,client_owner_email,status,offer_revision,created_at,updated_at)
            VALUES('prior-client','prior','provider','provider@example.test','buyer','buyer@example.test','active',3,'2026-01-01','2026-01-01')",[]).unwrap();
        conn.execute_batch(MIGRATIONS.iter().find(|(v, _)| *v == 124).unwrap().1)
            .unwrap();
        let facts:(String,String,i64)=conn.query_row("SELECT h.status,s.status,s.offer_revision FROM router_ssh_hosts h JOIN client_market_subscriptions s ON s.host_id=h.id WHERE h.id='prior'",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap();
        assert_eq!(facts, ("allocated".into(), "active".into(), 3));
        // Hosts listed before health reporting keep their availability and are queued
        // for reporter installation; the legacy exemption ends at the first report.
        let agent: (i64, i64, Option<i64>) = conn
            .query_row(
                "SELECT legacy,maintenance_pending,admitted_hour FROM client_host_agents WHERE host_id='prior'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(agent, (1, 1, None));
        let queued: (String, i64) = conn
            .query_row(
                "SELECT status,attempts FROM client_binary_preparations WHERE host_id='prior'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(queued, ("pending".into(), 0));
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM client_host_tenancies WHERE installation_id='prior-client' AND host_id='prior'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        // Returning the legacy Host to the pool after its rental must not be rejected.
        conn.execute(
            "UPDATE router_ssh_hosts SET status='idle',installation_id=NULL WHERE id='prior'",
            [],
        )
        .unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM client_host_hour_reports", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
        assert!(conn.execute("INSERT INTO router_ssh_hosts(id,ip,port,host_owner_email,status,created_at,updated_at) VALUES('new','192.0.2.11',22,'provider@example.test','idle','2026-01-01','2026-01-01')",[]).is_err());
    }

    use super::*;

    // Includes live-health evidence (0109), ordered route candidates (0110),
    // resource tariffs/capabilities (0111), owner model prices (0113), and
    // browser/financial credentials, risk evidence and recovery (0114–0116).
    // Migration 124 Host health adds eight tables, including retired Host IDs by address.
    // Migration 125 adds the lease-bound initial monitor bootstrap queue.
    // Migration 126 adds the year-long Host health day aggregate.
    // Migration 127 adds seven online leasing tables and removes obsolete SSH operations.
    // Migration 132 adds the durable Client identity and audited identity alias tables.
    // Migration 136 adds the per-window Share value quota breakdown table.
    // Migrations 137–139 add the Agent detection policy, three capture audit
    // tables and the per-Agent routing layer settings.
    // Migration 140 adds voucher inventory, orders, configuration and evidence (ten tables).
    // Migration 144 adds the Client restart/shutdown operation table.
    // Migration 145 rebuilds the subdomain takeover table and adds the
    // public host label history table.
    // Migration 148 adds the voucher seller payment setup table.
    // Migration 150 adds market_voucher_redeem_failures.
    // Migration 151 rebuilds market_payment_channels in place and adds five
    // Binance Pay tables (accounts, orders, slots, transfers, payers).
    const CURRENT_SCHEMA_TABLE_COUNT: i64 = 327;

    /// The C2C reservation evidence view still proves the order's hold.
    fn c2c_reservation_preserved(conn: &Connection, order_id: &str) -> bool {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM market_verified_c2c_reservation_evidence WHERE id=?1)",
            params![order_id],
            |r| r.get(0),
        )
        .unwrap()
    }

    #[test]
    fn migration_114_revokes_existing_sessions_and_rotation_grace_only_once() {
        let conn = memory_connection();
        install_schema_through(&conn, 113);
        let old = crate::market_finance_auth::test_session(&conn, "pre-isolation");
        conn.execute(
            "UPDATE user_sessions SET rotated_at='2099-01-01T00:00:00Z' WHERE id=?1",
            params![old.session_id],
        )
        .unwrap();
        let version: i64 = conn
            .query_row(
                "SELECT auth_version FROM users WHERE id=?1",
                params![old.user_id],
                |r| r.get(0),
            )
            .unwrap();
        apply(&conn).unwrap();
        let retired: (bool, Option<String>, i64) = conn.query_row("SELECT s.revoked_at IS NOT NULL,s.rotated_at,u.auth_version FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE s.id=?1", params![old.session_id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap();
        assert_eq!(retired, (true, None, version + 1));
        let fresh = crate::market_finance_auth::test_session(&conn, "post-isolation");
        apply(&conn).unwrap();
        crate::market_finance_auth::require_live_session_tx(&conn, &fresh, "2026-11-17T12:00:00Z")
            .unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT auth_version FROM users WHERE id=?1",
                params![old.user_id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            version + 1
        );
    }

    #[test]
    fn migration_109_adds_live_health_without_inventing_evidence_or_rewriting_cycles_and_money() {
        let conn = memory_connection();
        install_schema_through(&conn, 108);
        conn.execute_batch(
            "INSERT INTO shares (share_id,capacity_pool_id,installation_id,share_name,app_type,
                 token_limit,tokens_used,requests_count,share_status,created_at,expires_at,updated_at)
             VALUES ('health-share','pool','server','Share','codex',100,25,3,'active',
                 'before','2099-01-01T00:00:00Z','before');
             INSERT INTO share_model_health_slots (share_id,slot_start,claim_token,claimed_at,
                 app_type,api_type,requested_model,status,checked_at,source,updated_at)
             VALUES ('health-share',1800,'claim',1800,'codex','openai','model',
                 'failed',1810,'tokenswitch-router-cycle:utc-1800',1810);",
        )
        .unwrap();
        crate::market_wallet::credit_verified_topup_tx(
            &conn,
            "buyer",
            "health-topup",
            1234,
            "receipt",
            "before",
        )
        .unwrap();
        let wallet =
            serde_json::to_value(crate::market_wallet::wallet_snapshot_tx(&conn, "buyer").unwrap())
                .unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(
            conn.query_row("SELECT model_health_degraded_threshold_ms,tokens_used,requests_count,updated_at FROM shares WHERE share_id='health-share'", [],
                |r| Ok((r.get::<_,Option<i64>>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,r.get::<_,String>(3)?))).unwrap(),
            (None,25,3,"before".into())
        );
        assert_eq!(
            conn.query_row("SELECT status,checked_at,source FROM share_model_health_slots WHERE share_id='health-share'", [],
                |r| Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?))).unwrap(),
            ("failed".into(),1810,"tokenswitch-router-cycle:utc-1800".into())
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM share_model_live_observations",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            serde_json::to_value(crate::market_wallet::wallet_snapshot_tx(&conn, "buyer").unwrap())
                .unwrap(),
            wallet
        );
        for invalid in [999, 30001] {
            assert!(
                conn.execute(
                    "UPDATE shares SET model_health_degraded_threshold_ms=?1",
                    params![invalid]
                )
                .is_err()
            );
        }
        conn.execute(
            "UPDATE shares SET model_health_degraded_threshold_ms=6000",
            [],
        )
        .unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap(),
            CURRENT_SCHEMA_TABLE_COUNT
        );
    }

    #[test]
    fn migration_107_adds_share_settlement_without_rewriting_wallets_or_old_terms() {
        let conn = memory_connection();
        install_schema_through(&conn, 106);
        crate::market_wallet::credit_verified_topup_tx(
            &conn, "buyer", "topup", 100, "receipt", "before",
        )
        .unwrap();
        let wallet =
            serde_json::to_value(crate::market_wallet::wallet_snapshot_tx(&conn, "buyer").unwrap())
                .unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM market_journal_postings", [], |r| {
                r.get(0)
            })
            .unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(
            serde_json::to_value(crate::market_wallet::wallet_snapshot_tx(&conn, "buyer").unwrap())
                .unwrap(),
            wallet
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM market_journal_postings", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            count
        );
        assert_eq!(
            conn.query_row(
                "SELECT rate_bps FROM share_termination_policies WHERE version=1",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1000
        );
        for table in [
            "share_termination_quote_terms",
            "share_termination_contract_terms",
            "share_termination_period_terms",
            "share_market_terminations",
            "share_termination_receipts",
            "share_termination_income",
        ] {
            assert_eq!(
                conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0,
                "{table}"
            );
        }
        assert!(
            conn.execute("UPDATE share_termination_policies SET rate_bps=0", [])
                .is_err()
        );
    }

    #[test]
    fn migration_106_preserves_prices_acks_projections_and_money_without_fabricating_activation() {
        let conn = memory_connection();
        install_schema_through(&conn, 105);
        conn.execute("INSERT INTO installations(id,public_key,platform,app_version,created_at,last_seen_at,control_secret_b64) VALUES('server','key','test','1','before','before','fixture')",[]).unwrap();
        conn.execute(
            "INSERT INTO share_value_pricing_snapshots VALUES('old','{}',1,'owner',1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO share_value_pricing_config VALUES(1,'old',7)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO share_value_pricing_acks VALUES('server','old',5)",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO share_value_quota_projections VALUES('server','share','user@example.test','epoch','window',2,'{}',6)",[]).unwrap();
        crate::market_wallet::credit_verified_topup_tx(
            &conn, "buyer", "topup", 100, "receipt", "before",
        )
        .unwrap();
        let wallet = crate::market_wallet::wallet_snapshot_tx(&conn, "buyer").unwrap();
        let postings = |conn: &Connection| {
            conn.prepare(
                "SELECT id,journal_id,signed_units FROM market_journal_postings ORDER BY id",
            )
            .unwrap()
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })
            .unwrap()
            .collect::<crate::db::Result<Vec<_>>>()
            .unwrap()
        };
        let before = postings(&conn);
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(postings(&conn), before);
        assert_eq!(
            serde_json::to_value(crate::market_wallet::wallet_snapshot_tx(&conn, "buyer").unwrap())
                .unwrap(),
            serde_json::to_value(wallet).unwrap()
        );
        assert_eq!(
            conn.query_row(
                "SELECT revision,version FROM share_value_pricing_config",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            )
            .unwrap(),
            ("old".into(), 7)
        );
        assert_eq!(
            conn.query_row(
                "SELECT acknowledged_at_ms FROM share_value_pricing_acks",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            5
        );
        assert_eq!(
            conn.query_row(
                "SELECT usage_watermark,synced_at_ms FROM share_value_quota_projections",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
            )
            .unwrap(),
            (2, 6)
        );
        for table in [
            "share_value_pricing_activations",
            "share_value_pricing_publication",
        ] {
            assert_eq!(
                conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
        }
    }

    #[test]
    fn migration_103_keeps_token_seats_and_frozen_rentals_without_inventing_value_usage() {
        let conn = memory_connection();
        conn.pragma_update(None, "foreign_keys", "OFF").unwrap();
        install_schema_through(&conn, 102);
        conn.execute("INSERT INTO share_market_seats(id,listing_id,position,status,token_limit,token_period_json,offer_revision,trial_token_limit,created_at,updated_at)
            VALUES('seat','listing',1,'occupied',1234,'\"day\"',7,500,'before','before')", []).unwrap();
        conn.execute("INSERT INTO share_market_subscriptions(id,seat_id,listing_id,share_id,installation_id,entitlement_id,owner_user_id,owner_email,renter_user_id,renter_email,status,token_limit,token_period_json,offer_revision,created_at,updated_at)
            VALUES('sub','seat','listing','share','install','entitlement','provider','provider@example.test','buyer','buyer@example.test','active',1234,'\"day\"',7,'before','before')", []).unwrap();
        let wallet_version: i64 = conn
            .query_row(
                "SELECT version FROM market_wallet_policy WHERE id=1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(conn.query_row("SELECT token_limit,trial_token_limit,offer_revision,value_limit_usd_micros,updated_at FROM share_market_seats WHERE id='seat'", [],
            |r| Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,String>(4)?))).unwrap(), (1234,500,7,None,"before".into()));
        assert_eq!(conn.query_row("SELECT token_limit,offer_revision,value_limit_usd_micros,value_pricing_revision,updated_at FROM share_market_subscriptions WHERE id='sub'", [],
            |r| Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,String>(4)?))).unwrap(), (1234,7,None,None,"before".into()));
        assert_eq!(
            conn.query_row(
                "SELECT version FROM market_wallet_policy WHERE id=1",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            wallet_version
        );
        assert!(
            conn.execute(
                "UPDATE share_market_seats SET value_limit_usd_micros='100' WHERE id='seat'",
                []
            )
            .is_err()
        );
        assert!(
            conn.execute(
                "UPDATE share_market_subscriptions SET value_limit_usd_micros='100' WHERE id='sub'",
                []
            )
            .is_err()
        );
    }

    #[test]
    fn migration_105_indexes_personal_history_without_rewriting_identities_or_finances() {
        let conn = memory_connection();
        install_schema_through(&conn, 104);
        conn.execute(
            "INSERT INTO client_market_rental_identities(id,buyer_user_id,provenance,created_at)
            VALUES('history','buyer','historical_record','before')",
            [],
        )
        .unwrap();
        apply(&conn).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            CURRENT_SCHEMA_TABLE_COUNT
        );
        assert_eq!(conn.query_row("SELECT buyer_user_id||':'||created_at FROM client_market_rental_identities WHERE id='history'", [], |r| r.get::<_,String>(0)).unwrap(),"buyer:before");
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM market_journal_postings", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name='idx_client_rental_history_buyer'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }

    #[test]
    fn migration_104_preserves_token_trials_and_installs_bounded_optional_usd_budgets() {
        let conn = memory_connection();
        conn.pragma_update(None, "foreign_keys", "OFF").unwrap();
        install_schema_through(&conn, 103);
        conn.execute("INSERT INTO market_share_trial_scopes(id,buyer_user_id,provider_user_id,share_id) VALUES('started','buyer','provider','share'),('unused','other','provider','share')", []).unwrap();
        conn.execute("INSERT INTO market_share_trial_contracts(contract_id,scope_id,entitlement_id,token_allowance,token_budget,tokens_used,usage_revision,created_at,updated_at)
            VALUES('old','started','entitlement',1000,900,100,4,'before','before')", []).unwrap();
        let version: i64 = conn
            .query_row(
                "SELECT version FROM market_trial_policy WHERE id=1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT unit FROM market_share_trial_scopes WHERE id='started'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "tokens"
        );
        assert_eq!(
            conn.query_row(
                "SELECT unit FROM market_share_trial_scopes WHERE id='unused'",
                [],
                |r| r.get::<_, Option<String>>(0)
            )
            .unwrap(),
            None
        );
        assert_eq!(conn.query_row("SELECT token_allowance,token_budget,tokens_used,usage_revision,value_allowance_usd_micros,value_budget_usd_micros,value_used_picos FROM market_share_trial_contracts WHERE contract_id='old'", [],
            |r| Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,r.get::<_,i64>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,Option<String>>(5)?,r.get::<_,String>(6)?))).unwrap(), (1000,900,100,4,None,None,"0".into()));
        assert_eq!(
            conn.query_row(
                "SELECT version,share_value_usd_micros FROM market_trial_policy WHERE id=1",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            )
            .unwrap(),
            (version, "1000000".into())
        );
        for invalid in ["", "01", "-1", "1e6", "1000000000000001"] {
            assert!(
                conn.execute(
                    "UPDATE market_trial_policy SET share_value_usd_micros=?1 WHERE id=1",
                    params![invalid]
                )
                .is_err(),
                "{invalid}"
            );
        }
        for valid in ["0", "1", "1000000000000000"] {
            conn.execute(
                "UPDATE market_trial_policy SET share_value_usd_micros=?1 WHERE id=1",
                params![valid],
            )
            .unwrap();
        }
        // Frozen USD amounts must be paired, exclusive of Token amounts,
        // canonical and no larger than the offered allowance.
        assert!(conn.execute("UPDATE market_share_trial_contracts SET value_allowance_usd_micros='100',value_budget_usd_micros='100' WHERE contract_id='old'", []).is_err());
        conn.execute("UPDATE market_share_trial_contracts SET token_allowance=0,token_budget=0 WHERE contract_id='old'", []).unwrap();
        assert!(conn.execute("UPDATE market_share_trial_contracts SET value_allowance_usd_micros='100' WHERE contract_id='old'", []).is_err());
        assert!(conn.execute("UPDATE market_share_trial_contracts SET value_budget_usd_micros='100' WHERE contract_id='old'", []).is_err());
        for (allowance, budget) in [("100", "101"), ("100", "01"), ("1000000000000001", "100")] {
            assert!(conn.execute("UPDATE market_share_trial_contracts SET value_allowance_usd_micros=?1,value_budget_usd_micros=?2 WHERE contract_id='old'", params![allowance,budget]).is_err());
        }
        for (allowance, budget) in [("0", "0"), ("100", "0"), ("100", "100")] {
            conn.execute("UPDATE market_share_trial_contracts SET value_allowance_usd_micros=?1,value_budget_usd_micros=?2 WHERE contract_id='old'", params![allowance,budget]).unwrap();
        }
        assert!(conn.execute("UPDATE market_share_trial_contracts SET value_used_picos='170141183460469231731687303715884105728' WHERE contract_id='old'", []).is_err());
    }

    #[test]
    fn migration_102_drops_only_the_dashboard_ux_table() {
        let conn = memory_connection();
        install_schema_through(&conn, 101);
        let tables = |conn: &Connection| -> i64 {
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
                [],
                |row| row.get(0),
            )
            .unwrap()
        };
        apply(&conn).unwrap();
        assert_eq!(tables(&conn), CURRENT_SCHEMA_TABLE_COUNT);
        let remaining: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('dashboard_ux_events', 'idx_dashboard_ux_events_created')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining, 0);
    }

    #[test]
    fn migration_101_adds_private_value_quotas_without_repricing_wallets_or_inventing_cache_ttl() {
        let conn = memory_connection();
        install_schema_through(&conn, 100);
        conn.execute("INSERT INTO share_request_logs(request_id,installation_id,share_id,share_name,provider_id,provider_name,
            app_type,model,request_model,status_code,latency_ms,input_tokens,output_tokens,cache_read_tokens,cache_creation_tokens,is_streaming,created_at)
            VALUES('old-value-log','install','share','Share','provider','Provider','claude','model','model',200,1,100,10,20,30,0,1)",[]).unwrap();
        let before: i64 = conn
            .query_row(
                "SELECT version FROM market_wallet_policy WHERE id=1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT version FROM market_wallet_policy WHERE id=1",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            before
        );
        assert_eq!(conn.query_row("SELECT input_tokens,cache_creation_tokens,cache_creation_5m_tokens,cache_creation_1h_tokens FROM share_request_logs WHERE request_id='old-value-log'",[],
            |r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,Option<i64>>(2)?,r.get::<_,Option<i64>>(3)?))).unwrap(),(100,30,None,None));
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM share_value_quota_projections",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row("SELECT count(*) FROM share_value_pricing_config", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn migration_100_bounds_new_channel_activation_without_rewriting_live_orders() {
        let conn = memory_connection();
        install_schema_through(&conn, 99);
        // Historical duplicate active merchants remain valid during upgrade.
        for id in ["first", "legacy"] {
            conn.execute(
                "INSERT INTO market_payment_channels
                (id,gateway_kind,display_name,enabled,created_at,updated_at)
                VALUES (?1,'dujiaopay',?1,1,'now','now')",
                params![id],
            )
            .unwrap();
        }
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM market_payment_channels WHERE rollout_state='live'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            2
        );
        // Edits and canary promotion on an existing activation remain possible.
        conn.execute("UPDATE market_payment_channels SET display_name='Edited',rollout_state='canary' WHERE id='first'", []).unwrap();
        conn.execute(
            "UPDATE market_payment_channels SET rollout_state='live' WHERE id='first'",
            [],
        )
        .unwrap();
        for (enabled, rollout) in [(1, "off"), (0, "canary"), (1, "live")] {
            assert!(
                conn.execute(
                    "INSERT INTO market_payment_channels
                (id,gateway_kind,display_name,enabled,rollout_state,created_at,updated_at)
                VALUES ('new','dujiaopay','New',?1,?2,'now','now')",
                    params![enabled, rollout]
                )
                .is_err()
            );
        }
        conn.execute(
            "INSERT INTO market_payment_channels
            (id,gateway_kind,display_name,enabled,rollout_state,archived_at,created_at,updated_at)
            VALUES ('archived','dujiaopay','Archived',1,'live','now','now','now')",
            [],
        )
        .unwrap();
        assert!(
            conn.execute(
                "UPDATE market_payment_channels SET archived_at=NULL WHERE id='archived'",
                []
            )
            .is_err()
        );
        conn.execute(
            "UPDATE market_payment_channels SET enabled=0 WHERE id='first'",
            [],
        )
        .unwrap();
        assert!(
            conn.execute(
                "UPDATE market_payment_channels SET enabled=1 WHERE id='first'",
                []
            )
            .is_err()
        );
        conn.execute(
            "UPDATE market_payment_channels SET enabled=0 WHERE id='legacy'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE market_payment_channels SET rollout_state='canary' WHERE id='first'",
            [],
        )
        .unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM market_journal_transactions",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
    }

    #[test]
    fn migration_99_preserves_rental_history_without_inventing_old_host_metadata() {
        let conn = memory_connection();
        install_schema_through(&conn, 98);
        conn.execute("INSERT INTO router_ssh_hosts (id,ip,port,host_owner_email,status,created_at,updated_at)
            VALUES ('host','192.0.2.99',22,'current@example.test','idle','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",[]).unwrap();
        conn.execute("INSERT INTO client_market_subscriptions
            (installation_id,host_id,provider_id,host_owner_email,client_user_id,client_owner_email,status,offer_revision,created_at,updated_at,client_subdomain)
            VALUES ('old-client','host','provider','synced@example.test','buyer','buyer@example.test','released',1,'2026-01-01T00:00:00Z','2026-01-02T00:00:00Z','old-name')",[]).unwrap();
        conn.execute("INSERT INTO client_market_subscription_events (id,installation_id,event_type,detail_json,created_at)
            VALUES ('activation','old-client','client_provisioned','{\"providerId\":\"provider\",\"hostOwnerEmail\":\"original@example.test\"}','2026-01-01T00:00:00Z')",[]).unwrap();
        for (job, installation, status) in [
            ("original", Some("old-client"), "succeeded"),
            ("retry", Some("old-client"), "failed"),
            ("never-delivered", None, "failed"),
        ] {
            conn.execute("INSERT INTO provisioning_jobs (id,type,host_id,client_owner_email,installation_id,status,created_at,updated_at)
                VALUES (?1,'create','host','buyer@example.test',?2,?3,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",params![job,installation,status]).unwrap();
        }
        let journals: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM market_journal_transactions",
                [],
                |r| r.get(0),
            )
            .unwrap();
        upgrade_schema_through(&conn, 99);
        upgrade_schema_through(&conn, 99);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM client_market_rental_identities",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            2
        );
        assert_eq!(conn.query_row("SELECT provider_email,host_ip,client_subdomain FROM client_market_rental_identities WHERE installation_id='old-client'",[],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,String>(2)?))).unwrap(),("original@example.test".into(),None,"old-name".into()));
        conn.execute("DELETE FROM router_ssh_hosts WHERE id='host'", [])
            .unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM client_market_rental_identities",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            2
        );
        assert_eq!(
            journals,
            conn.query_row(
                "SELECT COUNT(*) FROM market_journal_transactions",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap()
        );
    }

    #[test]
    fn migration_98_adds_client_workbench_indexes_without_new_financial_tables() {
        let conn = memory_connection();
        install_schema_through(&conn, 97);
        let tables: i64 = conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND (name LIKE 'market_%' OR name LIKE 'client_termination%')", [], |r| r.get(0)).unwrap();
        // Scope the no-new-tables guarantee to migration 98. Later wallet
        // security migrations intentionally introduce financial evidence.
        let (_, sql) = MIGRATIONS
            .iter()
            .find(|(version, _)| *version == 98)
            .unwrap();
        conn.execute_batch(sql).unwrap();
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_client_termination_host_history','idx_client_termination_provider_work')", [], |r| r.get::<_,i64>(0)).unwrap(), 2);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND (name LIKE 'market_%' OR name LIKE 'client_termination%')", [], |r| r.get::<_,i64>(0)).unwrap(), tables);
        conn.execute(
            "INSERT INTO schema_migrations(version,checksum,applied_at) VALUES(98,?1,'test')",
            params![migration_checksum(sql)],
        )
        .unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_client_termination_host_history','idx_client_termination_provider_work')", [], |r| r.get::<_,i64>(0)).unwrap(), 2);
    }

    #[test]
    fn migration_97_adds_notification_center_without_rewriting_market_events_or_read_state() {
        let conn = memory_connection();
        install_schema_through(&conn, 96);
        conn.execute(
            "INSERT INTO market_notification_outbox
            (id, audience, recipient_user_id, event_kind, object_kind, object_id, dedupe_key,
             status, next_attempt_at, read_at, created_at)
            VALUES ('existing', 'buyer', 'buyer', 'topup_credited', 'topup', 'order', 'once',
             'sent', '2026-10-28T00:00:00Z', '2026-10-28T00:01:00Z', '2026-10-28T00:00:00Z')",
            [],
        )
        .unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        let row: (String, String, String) = conn.query_row(
            "SELECT status, read_at, dedupe_key FROM market_notification_outbox WHERE id = 'existing'",
            [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!(
            row,
            ("sent".into(), "2026-10-28T00:01:00Z".into(), "once".into())
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM user_notification_events", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM user_notification_reads", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    mod client_trials;
    mod control_recovery;
    mod notification_safety;
    mod suspension;
    mod ultrafast;

    #[test]
    fn migration_95_freezes_new_client_terms_without_repricing_existing_periods() {
        let conn = memory_connection();
        install_schema_through(&conn, 94);
        let at = "2026-10-01T00:00:00+00:00";
        crate::market_wallet::credit_verified_topup_tx(
            &conn,
            "buyer",
            "existing-topup",
            1000,
            "receipt",
            at,
        )
        .unwrap();
        let debit = crate::market_wallet::debit_available_tx(
            &conn,
            "buyer",
            86400000,
            "unfulfilled",
            "period",
            "platform_period",
            "period",
            "debit",
            at,
        )
        .unwrap();
        conn.execute("INSERT INTO market_platform_contracts (id,product_kind,product_ref,trial_scope_ref,quote_id,
            request_fingerprint,buyer_user_id,provider_user_id,offer_revision,billing_model,cycle_price_minor,
            renewal_policy,status,created_at,updated_at,current_period_sequence)
            VALUES ('contract','client_host','job','host','quote','request','buyer','provider',1,'calendar_month',1000,'automatic','active',?1,?1,1)",params![at]).unwrap();
        conn.execute("INSERT INTO market_platform_periods (id,contract_id,sequence,period_start,period_end,settled_through_at,
            amount_units,debit_journal_id,debited_at,status,created_at,updated_at)
            VALUES ('period','contract',1,?1,'2026-11-01T00:00:00+00:00',?1,86400000,?2,?1,'open',?1,?1)",params![at,debit.id]).unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM client_termination_period_terms",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT rate_bps FROM client_termination_policies WHERE version=1",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1000
        );
        assert_eq!(conn.query_row("SELECT amount_units,fulfilled_units,refunded_units,termination_compensation_units FROM market_platform_periods WHERE id='period'",[],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,r.get::<_,i64>(3)?))).unwrap(),(86400000,0,0,0));
        crate::market_wallet::reconcile_wallet_tx(&conn, "buyer").unwrap();
        assert!(
            conn.execute("UPDATE client_termination_policies SET rate_bps=0", [])
                .is_err()
        );
    }

    fn memory_connection() -> Connection {
        Connection::open_in_memory().expect("open test database")
    }

    #[test]
    fn migration_93_separates_trial_defaults_from_fees_without_rewriting_explicit_seat_terms() {
        let conn = memory_connection();
        install_schema_through(&conn, 92);
        conn.execute("UPDATE market_wallet_policy SET default_client_trial_hours=24,maintenance_fee_bps=725 WHERE id=1",[]).unwrap();
        let wallet_version: i64 = conn
            .query_row(
                "SELECT version FROM market_wallet_policy WHERE id=1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        apply(&conn).unwrap();
        let defaults = crate::market_trial_policy::policy_tx(&conn).unwrap();
        assert_eq!(
            (
                defaults.version,
                defaults.client_hours,
                defaults.share_hours,
                defaults.share_tokens
            ),
            (1, 24, 12, 1_000_000)
        );
        let fees = crate::market_wallet_policy::policy_tx(&conn).unwrap();
        assert_eq!(
            (fees.version, fees.maintenance_fee_bps),
            (wallet_version, 725)
        );
        assert!(
            conn.query_row(
                "SELECT default_client_trial_hours FROM market_wallet_policy",
                [],
                |row| row.get::<_, i64>(0)
            )
            .is_err()
        );
        for (hours, tokens) in [(0, 0), (720, crate::market_trial_policy::MAX_TOKENS)] {
            conn.execute(
                "UPDATE market_trial_policy SET share_hours=?1,share_tokens=?2 WHERE id=1",
                params![hours, tokens],
            )
            .unwrap();
        }
        for (hours, tokens) in [
            (-1, 0),
            (721, 0),
            (12, crate::market_trial_policy::MAX_TOKENS + 1),
        ] {
            assert!(
                conn.execute(
                    "UPDATE market_trial_policy SET share_hours=?1,share_tokens=?2 WHERE id=1",
                    params![hours, tokens]
                )
                .is_err()
            );
        }
        apply(&conn).unwrap();
        assert_eq!(
            crate::market_trial_policy::policy_tx(&conn)
                .unwrap()
                .share_hours,
            720
        );
    }

    #[test]
    fn migrations_92_and_93_add_inherited_client_trials_and_preserve_frozen_quotes_and_money() {
        let conn = memory_connection();
        install_schema_through(&conn, 91);
        let at = "2026-10-27T00:00:00Z";
        conn.execute(
            "INSERT INTO router_ssh_hosts(id,ip,port,host_owner_email,status,created_at,updated_at)
            VALUES('trial-host','192.0.2.1',22,'provider@example.test','idle',?1,?1)",
            params![at],
        )
        .unwrap();
        conn.execute("INSERT INTO client_market_allocation_quote_items(id,quote_id,position,host_id,provider_id,host_owner_email,offer_revision,wallet_trial_seconds)
            VALUES('trial-item','trial-quote',0,'trial-host','provider','provider@example.test',1,1234)", []).unwrap();
        crate::market_wallet::credit_verified_topup_tx(
            &conn,
            "trial-buyer",
            "topup",
            1000,
            "receipt",
            at,
        )
        .unwrap();
        let before = crate::market_wallet::wallet_snapshot_tx(&conn, "trial-buyer").unwrap();
        let journals: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM market_journal_transactions",
                [],
                |r| r.get(0),
            )
            .unwrap();
        upgrade_schema_through(&conn, 93);
        assert_eq!(
            conn.query_row(
                "SELECT client_hours FROM market_trial_policy WHERE id=1",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            12
        );
        assert_eq!(
            conn.query_row(
                "SELECT trial_hours FROM router_ssh_hosts WHERE id='trial-host'",
                [],
                |r| r.get::<_, Option<i64>>(0)
            )
            .unwrap(),
            None
        );
        assert_eq!(conn.query_row("SELECT wallet_trial_seconds,wallet_trial_allowance_seconds FROM client_market_allocation_quote_items WHERE id='trial-item'", [], |r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?))).unwrap(), (1234,43200));
        conn.execute(
            "UPDATE router_ssh_hosts SET trial_hours=0 WHERE id='trial-host'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE market_trial_policy SET client_hours=0 WHERE id=1",
            [],
        )
        .unwrap();
        upgrade_schema_through(&conn, 93);
        assert_eq!(
            conn.query_row(
                "SELECT trial_hours FROM router_ssh_hosts WHERE id='trial-host'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT client_hours FROM market_trial_policy WHERE id=1",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        for invalid in [-1, 721] {
            assert!(
                conn.execute(
                    "UPDATE market_trial_policy SET client_hours=?1 WHERE id=1",
                    params![invalid]
                )
                .is_err()
            );
            assert!(
                conn.execute(
                    "UPDATE router_ssh_hosts SET trial_hours=?1 WHERE id='trial-host'",
                    params![invalid]
                )
                .is_err()
            );
        }
        let after = crate::market_wallet::wallet_snapshot_tx(&conn, "trial-buyer").unwrap();
        assert_eq!(
            (before.posted_units, before.held_units, before.version),
            (after.posted_units, after.held_units, after.version)
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM market_journal_transactions",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            journals
        );
    }

    #[test]
    fn migration_90_preserves_legacy_credentials_and_money_through_session_isolation() {
        let conn = memory_connection();
        install_schema_through(&conn, 89);
        let at = "2026-10-27T00:00:00Z";
        conn.execute("INSERT INTO users(id,email_normalized,status,email_verified_at,created_at,last_login_at)
            VALUES('password-upgrade','upgrade@example.test','active',?1,?1,?1)", params![at]).unwrap();
        conn.execute("INSERT INTO user_sessions(id,user_id,auth_source_kind,auth_source_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at,created_at,last_used_at)
            VALUES('old-session','password-upgrade','auth_device','browser','old-access','old-refresh','2099-01-01T00:00:00Z','2099-02-01T00:00:00Z',?1,?1)", params![at]).unwrap();
        conn.execute("INSERT INTO user_api_tokens(id,user_id,name,token_hash,token_prefix,scopes_json,created_at)
            VALUES('old-api-token','password-upgrade','default','api-hash','api-prefix','[]',?1)", params![at]).unwrap();
        crate::market_wallet::credit_verified_topup_tx(
            &conn,
            "password-upgrade",
            "upgrade-topup",
            1234,
            "receipt",
            at,
        )
        .unwrap();
        let before = crate::market_wallet::wallet_snapshot_tx(&conn, "password-upgrade").unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT auth_version FROM users WHERE id='password-upgrade'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1 // Migration 114 retires pre-isolation logins, once.
        );
        let session: (String, String, i64, String, Option<String>, Option<String>, bool) = conn.query_row(
            "SELECT access_token_hash,refresh_token_hash,auth_version,auth_method,email_authenticated_at,login_event_id,revoked_at IS NOT NULL FROM user_sessions WHERE id='old-session'", [],
            |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).unwrap();
        assert_eq!(
            session,
            (
                "old-access".into(),
                "old-refresh".into(),
                0,
                "legacy".into(),
                None,
                None,
                true
            )
        );
        assert_eq!(
            conn.query_row(
                "SELECT token_hash FROM user_api_tokens WHERE id='old-api-token'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "api-hash"
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM user_password_credentials", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
        let after = crate::market_wallet::wallet_snapshot_tx(&conn, "password-upgrade").unwrap();
        assert_eq!(
            (before.posted_units, before.held_units, before.version),
            (after.posted_units, after.held_units, after.version)
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
    }

    #[test]
    fn migration_85_preserves_historical_transfer_proof_and_retires_financial_codes() {
        let conn = memory_connection();
        install_schema_through(&conn, 84);
        let at = "2026-10-25T12:00:00Z";
        let fp = "sender:recipient:86400:q";
        let j = crate::market_wallet::post_journal_tx(
            &conn,
            "wallet_transfer",
            "old",
            "transfer",
            fp,
            &[
                crate::market_wallet::Posting {
                    kind: "wallet_available",
                    subject_id: "sender",
                    signed_units: 86400,
                },
                crate::market_wallet::Posting {
                    kind: "wallet_available",
                    subject_id: "recipient",
                    signed_units: -86400,
                },
            ],
            at,
        )
        .unwrap();
        conn.execute_batch("INSERT INTO market_wallet_transfer_quotes VALUES('q','sender','recipient','s@test','r@test',86400,'2026-10-25T12:15:00Z','2026-10-25T11:59:00Z');
            INSERT INTO market_wallet_transfer_challenges(id,quote_id,code_mac,key_version,attempts,expires_at,delivered_at,consumed_at,created_ip,created_at)
            VALUES('c','q','historical-mac',1,1,'2026-10-25T12:10:00Z','2026-10-25T11:59:30Z','2026-10-25T12:00:00Z','test','2026-10-25T11:59:00Z');").unwrap();
        conn.execute("INSERT INTO market_wallet_transfers VALUES('old','sender','recipient','s@test','r@test',86400,'q','c','idem',?1,?2,?3)",params![fp,j.id,at]).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM market_verified_wallet_transfer_evidence",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM market_verified_wallet_transfer_evidence WHERE id='old'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        let row:(String,String,String,i64,Option<String>)=conn.query_row("SELECT id,journal_id,challenge_id,amount_units,authorization_id FROM market_wallet_transfers",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).unwrap();
        assert_eq!(row, ("old".into(), j.id, "c".into(), 86400, None));
        for sql in [
            "UPDATE market_wallet_transfer_challenges SET attempts=2",
            "DELETE FROM market_wallet_transfer_challenges",
            "INSERT INTO market_wallet_transfer_challenges SELECT 'new',quote_id,code_mac,key_version,attempts,expires_at,delivered_at,consumed_at,created_ip,created_at FROM market_wallet_transfer_challenges",
        ] {
            assert!(conn.execute(sql, []).is_err(), "{sql}");
        }
        let retired = conn.execute("INSERT INTO market_c2c_challenges(id,order_id,seller_id,email,binding,code_mac,key_version,created_ip,expires_at,created_at) VALUES('c','o','seller','s@test','old-binding','mac',1,'test','2026-10-25T12:10:00Z',?1)",params![at]).unwrap_err();
        assert!(
            retired
                .to_string()
                .contains("financial email codes retired")
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
    }

    #[test]
    fn migration_85_session_evidence_survives_session_lifecycle_and_rejects_invalid_times() {
        let conn = memory_connection();
        apply(&conn).unwrap();
        let session = crate::market_finance_auth::test_session(&conn, "sender");
        let proof = crate::market_finance_auth::record_tx(
            &conn,
            &session,
            "sender",
            "wallet_transfer",
            "transfer",
            "recipient",
            86400,
            0,
            "f",
            "transfer_confirmed",
            "2026-10-25T12:00:00Z",
        )
        .unwrap();
        // Evidence is deliberately independent of auth_sessions cleanup.
        assert_eq!(
            conn.query_row(
                "SELECT session_reference FROM market_financial_authorizations WHERE id=?1",
                params![proof],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            session.session_id
        );
        assert!(
            conn.execute(
                "UPDATE market_financial_authorizations SET session_reference='another'",
                []
            )
            .is_err()
        );
        assert!(
            conn.execute("DELETE FROM market_financial_authorizations", [])
                .is_err()
        );
        for column in [
            "session_authenticated_at",
            "session_access_expires_at",
            "created_at",
        ] {
            let columns = [
                "id",
                "actor_user_id",
                "session_reference",
                "auth_source_kind",
                "session_authenticated_at",
                "session_access_expires_at",
                "operation_kind",
                "object_id",
                "counterparty_user_id",
                "amount_units",
                "expected_version",
                "fingerprint",
                "acknowledgement",
                "created_at",
            ];
            let projection = columns
                .iter()
                .map(|c| {
                    if *c == "id" || *c == "object_id" {
                        "'new'".to_string()
                    } else if *c == column {
                        "'invalid'".to_string()
                    } else {
                        c.to_string()
                    }
                })
                .collect::<Vec<_>>()
                .join(",");
            assert!(conn.execute(&format!("INSERT INTO market_financial_authorizations SELECT {projection} FROM market_financial_authorizations"),[]).is_err(),"{column}");
        }
    }

    #[test]
    fn migration_86_preserves_feed_without_replaying_already_delivered_mail() {
        let conn = memory_connection();
        install_schema_through(&conn, 85);
        crate::market_notifications::enqueue_user_notification_tx(
            &conn,
            "buyer",
            "buyer",
            "topup_credited",
            "topup",
            "o",
            "historical",
            serde_json::json!({"amountMinor":100}),
            "2026-10-25T12:00:00Z",
        )
        .unwrap();
        conn.execute("UPDATE market_notification_outbox SET status='sent',delivered_channels='email',sent_at='2026-10-25T12:00:10Z'",[]).unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM market_notification_deliveries",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM market_notification_outbox WHERE status='sent' AND delivered_channels='email'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    }

    #[test]
    fn migration_87_separates_provider_contacts_without_copying_payment_methods_or_money() {
        let conn = memory_connection();
        install_schema_through(&conn, 86);
        let at = "2026-10-26T00:00:00Z";
        conn.execute("INSERT INTO users(id,email_normalized,status,created_at,last_login_at) VALUES('provider','provider@example.test','active',?1,?1)", params![at]).unwrap();
        let contacts = r#"[{"channel":"telegram","handle":"@support"}]"#;
        conn.execute(r#"INSERT INTO account_payment_profiles(user_id,owner_email,methods_json,contacts_json,updated_at) VALUES('provider','provider@example.test','[{"kind":"binance"}]',?1,?2)"#,params![contacts,at]).unwrap();
        conn.execute("INSERT INTO account_payment_profiles(user_id,owner_email,contacts_json,updated_at) VALUES('orphan','orphan@example.test','[]',?1)",params![at]).unwrap();
        crate::market_wallet::credit_verified_topup_tx(
            &conn,
            "provider",
            "contact-migration",
            123,
            "receipt",
            at,
        )
        .unwrap();
        let before = crate::market_wallet::wallet_snapshot_tx(&conn, "provider").unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        let saved: String = conn
            .query_row(
                "SELECT contacts_json FROM market_provider_contacts WHERE user_id = 'provider'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(saved, contacts);
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM market_provider_contacts", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            1
        );
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM pragma_table_info('market_provider_contacts') WHERE name = 'methods_json'", [], |row|row.get::<_,i64>(0)).unwrap(), 0);
        let after = crate::market_wallet::wallet_snapshot_tx(&conn, "provider").unwrap();
        assert_eq!(after.posted_units, before.posted_units);
        assert_eq!(after.held_units, before.held_units);
        crate::market_wallet::reconcile_wallet_tx(&conn, "provider").unwrap();
    }

    #[test]
    fn migration_84_preserves_frozen_orders_and_requires_explicit_automatic_consent() {
        let conn = memory_connection();
        install_schema_through(&conn, 83);
        let at = "2026-10-23T12:00:00Z";
        for user in ["seller", "buyer", "paused", "suspended", "auto-paused"] {
            conn.execute("INSERT INTO users(id,email_normalized,status,email_verified_at,created_at,last_login_at) VALUES(?1,?2,'active',?3,?3,?3)",params![user,format!("{user}@example.test"),at]).unwrap();
        }
        crate::market_wallet::credit_verified_topup_tx(
            &conn,
            "seller",
            "migration84-funding",
            20000,
            "receipt",
            at,
        )
        .unwrap();
        for (user, enabled, suspended) in [
            ("seller", true, false),
            ("paused", false, false),
            ("suspended", true, true),
            ("auto-paused", true, false),
        ] {
            conn.execute("INSERT INTO market_c2c_sellers(user_id,version,enabled,suspended,display_name,description,currency,price_bps,min_minor,max_minor,created_at,updated_at) VALUES(?1,7,?2,?3,?1,'Contact seller','USD',10000,100,10000,?4,?4)",params![user,enabled,suspended,at]).unwrap();
        }
        conn.execute("UPDATE market_c2c_sellers SET auto_pause_reason='acceptance_timeout',auto_paused_at=?1,auto_pause_order_id='awaiting_seller' WHERE user_id='auto-paused'",params![at]).unwrap();
        for (status, accepted, paid) in [
            ("awaiting_seller", false, false),
            ("awaiting_payment", true, false),
            ("paid", true, true),
            ("disputed", false, true),
            ("cancelled", false, false),
            ("expired", true, false),
            ("released", true, true),
        ] {
            conn.execute("INSERT INTO market_c2c_quotes(id,buyer_id,seller_id,seller_version,policy_version,credit_minor,pay_minor,currency,fx_micros,price_bps,seller_name,description,contact,payment_method,payment_details,payment_minutes,expires_at,created_at,flow_version,acceptance_minutes) VALUES(?1,'buyer','seller',7,1,1000,1000,'USD',1000000,10000,'Seller','Frozen description','','','',30,'2026-10-23T12:05:00Z',?2,2,10)",params![status,at]).unwrap();
            let amount = crate::market_wallet::units_from_minor(1000).unwrap();
            let hold = crate::market_wallet::reserve_wallet_tx(
                &conn,
                "seller",
                "c2c_order",
                status,
                "c2c",
                amount,
                None,
                at,
            )
            .unwrap();
            let deadline = accepted.then_some("2026-10-23T12:39:00Z");
            let released_at = (status == "released").then_some("2026-10-23T12:11:00Z");
            let release_journal = if let Some(released_at) = released_at {
                // Seed the historical sealed delivery, not new money. Its
                // projections and original release identity must also survive.
                crate::market_wallet::ensure_wallet_tx(&conn, "buyer", at).unwrap();
                let j = crate::market_wallet::post_journal_tx(
                    &conn,
                    "c2c_order",
                    status,
                    "release",
                    &format!("seller:buyer:{amount}:{status}"),
                    &[
                        crate::market_wallet::Posting {
                            kind: "wallet_held",
                            subject_id: "seller",
                            signed_units: amount,
                        },
                        crate::market_wallet::Posting {
                            kind: "wallet_available",
                            subject_id: "buyer",
                            signed_units: -amount,
                        },
                    ],
                    released_at,
                )
                .unwrap();
                conn.execute("UPDATE market_wallet_holds SET remaining_units=0,status='captured',updated_at=?2 WHERE id=?1",params![hold,released_at]).unwrap();
                conn.execute("UPDATE market_wallet_accounts SET posted_units=posted_units-?1,held_units=held_units-?1,version=version+1,updated_at=?2 WHERE user_id='seller'",params![amount,released_at]).unwrap();
                conn.execute("UPDATE market_wallet_accounts SET posted_units=posted_units+?1,version=version+1,updated_at=?2 WHERE user_id='buyer'",params![amount,released_at]).unwrap();
                Some(j.id)
            } else {
                None
            };
            conn.execute("INSERT INTO market_c2c_orders(id,quote_id,buyer_id,seller_id,idempotency_key,amount_units,hold_id,status,terms_version,payment_deadline,paid_at,late_payment_reported,acceptance_deadline,accepted_at,created_ip,created_at,updated_at,released_at,release_journal_id) VALUES(?1,?1,'buyer','seller',?1,?2,?3,?1,2,?4,?5,?6,'2026-10-23T12:10:00Z',?7,'127.0.0.1',?8,?8,?9,?10)",params![status,amount,hold,deadline,paid.then_some(if accepted {"2026-10-23T12:10:00Z"} else {at}),status=="disputed",accepted.then_some("2026-10-23T12:09:00Z"),at,released_at,release_journal]).unwrap();
            if matches!(status, "cancelled" | "expired") {
                crate::market_wallet::release_hold_tx(&conn, &hold, at).unwrap();
            }
            conn.execute("INSERT INTO market_c2c_events(id,order_id,actor_id,action,note,created_at) VALUES(?1,?1,'buyer','created','Exact original evidence',?2)",params![status,at]).unwrap();
            conn.execute("INSERT INTO market_c2c_challenges(id,order_id,seller_id,email,binding,code_mac,key_version,attempts,delivered_at,expires_at,created_ip,created_at) VALUES(?1,?1,'seller','seller@example.test','original-binding','original-mac',1,2,?2,'2026-10-23T12:10:00Z','127.0.0.1',?2)",params![status,at]).unwrap();
        }
        // Snapshot every original column, including NULLs and financial
        // projections, not just row counts. Quotes gain one new column only.
        let mut snapshots = Vec::new();
        for table in [
            "market_c2c_sellers",
            "market_c2c_quotes",
            "market_c2c_orders",
            "market_c2c_events",
            "market_c2c_challenges",
            "market_wallet_holds",
            "market_wallet_accounts",
            "market_journal_transactions",
            "market_journal_postings",
            "market_journal_seals",
        ] {
            let columns = conn
                .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
                .unwrap()
                .query_map([], |r| r.get::<_, String>(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            let sql = format!(
                "SELECT json_array({}) FROM {table} ORDER BY 1",
                columns.join(",")
            );
            let rows = conn
                .prepare(&sql)
                .unwrap()
                .query_map([], |r| r.get::<_, String>(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            snapshots.push((sql, rows));
        }
        // Unfinished C2C orders block migration 142, so stop just before it.
        upgrade_schema_through(&conn, C2C_RETIREMENT_VERSION - 1);
        for (sql, before) in snapshots {
            let after = conn
                .prepare(&sql)
                .unwrap()
                .query_map([], |r| r.get::<_, String>(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            assert_eq!(before, after, "{sql}");
        }
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM market_c2c_sellers WHERE auto_accept_terms_version=0 AND auto_accept_consented_at IS NULL",[],|r|r.get::<_,i64>(0)).unwrap(),4);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM market_c2c_quotes WHERE flow_version=2 AND auto_accept_authorized_at IS NULL",[],|r|r.get::<_,i64>(0)).unwrap(),7);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM market_notification_outbox WHERE dedupe_key LIKE 'c2c-auto-accept-upgrade:%'",[],|r|r.get::<_,i64>(0)).unwrap(),3);
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM pragma_table_info('market_c2c_policy') WHERE name='acceptance_minutes'",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            315,
            "schema v141 before C2C retirement"
        );
        for id in [
            "awaiting_seller",
            "awaiting_payment",
            "paid",
            "disputed",
            "cancelled",
            "expired",
            "released",
        ] {
            assert!(c2c_reservation_preserved(&conn, id), "{id}");
        }
        crate::market_wallet::reconcile_wallet_tx(&conn, "seller").unwrap();
        assert!(
            conn.execute(
                "UPDATE market_c2c_quotes SET flow_version=3 WHERE id='awaiting_seller'",
                []
            )
            .is_err()
        );
        assert!(conn.execute("UPDATE market_c2c_orders SET payment_deadline='2026-10-23T14:00:00Z' WHERE id='awaiting_payment'",[]).is_err());
        assert!(
            conn.execute(
                "UPDATE market_c2c_sellers SET auto_accept_terms_version=3 WHERE user_id='seller'",
                []
            )
            .is_err()
        );
    }

    #[test]
    fn migration_83_preserves_active_reservations_evidence_and_running_deadlines() {
        let conn = memory_connection();
        install_schema_through(&conn, 82);
        let at = "2026-10-23T12:00:00Z";
        for user in ["seller", "buyer", "paused", "suspended"] {
            conn.execute("INSERT INTO users(id,email_normalized,status,email_verified_at,created_at,last_login_at) VALUES(?1,?2,'active',?3,?3,?3)", params![user, format!("{user}@example.test"), at]).unwrap();
        }
        crate::market_wallet::credit_verified_topup_tx(
            &conn,
            "seller",
            "upgrade-funding",
            20000,
            "receipt",
            at,
        )
        .unwrap();
        for (user, enabled, suspended) in [
            ("seller", true, false),
            ("paused", false, false),
            ("suspended", true, true),
        ] {
            conn.execute("INSERT INTO market_c2c_sellers(user_id,version,enabled,suspended,display_name,description,currency,price_bps,min_minor,max_minor,heartbeat_at,created_at,updated_at) VALUES(?1,4,?2,?3,?1,'Contact seller','USD',10000,100,10000,?4,?4,?4)", params![user,enabled,suspended,at]).unwrap();
        }
        conn.execute("INSERT INTO market_c2c_quotes(id,buyer_id,seller_id,seller_version,policy_version,credit_minor,pay_minor,currency,fx_micros,price_bps,seller_name,description,contact,payment_method,payment_details,payment_minutes,expires_at,created_at) VALUES('quote83','buyer','seller',4,1,1000,1000,'USD',1000000,10000,'Seller','Contact seller','','','',30,'2026-10-23T12:05:00Z',?1)", params![at]).unwrap();
        let amount = crate::market_wallet::units_from_minor(1000).unwrap();
        let hold = crate::market_wallet::reserve_wallet_tx(
            &conn,
            "seller",
            "c2c_order",
            "order83",
            "c2c",
            amount,
            None,
            at,
        )
        .unwrap();
        conn.execute("INSERT INTO market_c2c_orders(id,quote_id,buyer_id,seller_id,idempotency_key,amount_units,hold_id,status,terms_version,payment_deadline,created_ip,created_at,updated_at) VALUES('order83','quote83','buyer','seller','upgrade-key',?1,?2,'awaiting_payment',1,'2026-10-23T12:30:00Z','127.0.0.1',?3,?3)", params![amount, hold, at]).unwrap();
        conn.execute("INSERT INTO market_c2c_events(id,order_id,actor_id,action,note,created_at) VALUES('event83','order83','buyer','created','Frozen evidence',?1)", params![at]).unwrap();
        conn.execute("INSERT INTO market_c2c_challenges(id,order_id,seller_id,email,binding,code_mac,key_version,attempts,delivered_at,expires_at,created_ip,created_at) VALUES('challenge83','order83','seller','seller@example.test','frozen-binding','secret-mac',1,2,?1,'2026-10-23T12:10:00Z','127.0.0.1',?1)", params![at]).unwrap();
        let before = crate::market_wallet::wallet_snapshot_tx(&conn, "seller").unwrap();
        let postings: i64 = conn
            .query_row("SELECT COUNT(*) FROM market_journal_postings", [], |r| {
                r.get(0)
            })
            .unwrap();
        // Unfinished C2C orders block migration 142, so stop just before it.
        upgrade_schema_through(&conn, C2C_RETIREMENT_VERSION - 1);
        let after = crate::market_wallet::wallet_snapshot_tx(&conn, "seller").unwrap();
        assert_eq!(
            (before.posted_units, before.held_units, before.version),
            (after.posted_units, after.held_units, after.version)
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM market_journal_postings", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            postings
        );
        let preserved: (i64,String,Option<String>,Option<String>) = conn.query_row("SELECT terms_version,payment_deadline,acceptance_deadline,accepted_at FROM market_c2c_orders WHERE id='order83'", [], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
        assert_eq!(preserved, (1, "2026-10-23T12:30:00Z".into(), None, None));
        assert_eq!(
            conn.query_row(
                "SELECT note FROM market_c2c_events WHERE id='event83'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "Frozen evidence"
        );
        assert_eq!(conn.query_row("SELECT binding,code_mac,attempts FROM market_c2c_challenges WHERE id='challenge83'", [], |r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,i64>(2)?))).unwrap(), ("frozen-binding".into(),"secret-mac".into(),2));
        for (user, expected_enabled, expected_suspended) in [
            ("seller", true, false),
            ("paused", false, false),
            ("suspended", true, true),
        ] {
            let state:(bool,bool,i64,Option<String>) = conn.query_row("SELECT enabled,suspended,version,auto_pause_reason FROM market_c2c_sellers WHERE user_id=?1",params![user],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
            assert_eq!(state, (expected_enabled, expected_suspended, 4, None));
        }
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM pragma_table_info('market_c2c_sellers') WHERE name='heartbeat_at'", [], |r|r.get::<_,i64>(0)).unwrap(),0);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM market_notification_outbox WHERE dedupe_key LIKE 'c2c-acceptance-upgrade:%'", [], |r|r.get::<_,i64>(0)).unwrap(),2);
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
        assert!(c2c_reservation_preserved(&conn, "order83"));
        crate::market_wallet::reconcile_wallet_tx(&conn, "seller").unwrap();
        assert!(conn.execute("UPDATE market_c2c_orders SET payment_deadline='2026-10-23T15:00:00Z' WHERE id='order83'", []).is_err());
    }

    #[test]
    fn migration_82_isolates_new_publication_rails_without_rewriting_existing_offers() {
        let conn = memory_connection();
        install_schema_through(&conn, 81);
        conn.execute_batch("INSERT INTO share_market_listings
            (id,share_id,installation_id,owner_user_id,owner_email,status,created_at,updated_at)
            VALUES ('listing','share','installation','provider','provider@example.test','active','t','t');
            INSERT INTO share_market_seats
            (id,listing_id,position,status,token_period_json,daily_rate_minor,currency,created_at,updated_at)
            VALUES ('old-seat','listing',1,'available','null',100,'USD','t','t');
            INSERT INTO router_ssh_hosts
            (id,ip,port,host_owner_email,status,created_at,updated_at,daily_rate_minor,currency)
            VALUES ('old-host','192.0.2.10',22,'provider@example.test','idle','t','t',100,'USD');").unwrap();
        let rail = |table: &str, id: &str| -> String {
            conn.query_row(
                &format!("SELECT funding_rail FROM {table} WHERE id=?1"),
                params![id],
                |r| r.get(0),
            )
            .unwrap()
        };
        assert_eq!(rail("share_market_seats", "old-seat"), "legacy_provider");
        assert_eq!(rail("router_ssh_hosts", "old-host"), "legacy_provider");
        upgrade_schema_through(&conn, 82);
        for (i, mode) in ["disabled", "shadow", "enabled"].iter().enumerate() {
            conn.execute(
                "UPDATE market_finance_control SET mode=?1,cutover_approved_at=NULL WHERE id=1",
                params![mode],
            )
            .unwrap();
            conn.execute("INSERT INTO share_market_seats
                (id,listing_id,position,status,token_period_json,daily_rate_minor,currency,created_at,updated_at)
                VALUES (?1,'listing',?2,'available','null',100,'USD','t','t')", params![mode, i as i64 + 2]).unwrap();
            conn.execute(
                "INSERT INTO router_ssh_hosts
                (id,ip,port,host_owner_email,status,created_at,updated_at,daily_rate_minor,currency)
                VALUES (?1,?2,22,'provider@example.test','onboarding','t','t',100,'USD')",
                params![mode, format!("192.0.2.{}", i + 20)],
            )
            .unwrap();
            assert_eq!(rail("share_market_seats", mode), "platform_wallet");
            assert_eq!(rail("router_ssh_hosts", mode), "platform_wallet");
            assert_eq!(rail("share_market_seats", "old-seat"), "legacy_provider");
            assert_eq!(rail("router_ssh_hosts", "old-host"), "legacy_provider");
        }
        conn.execute_batch(
            "UPDATE share_market_seats SET status='reserved' WHERE id='old-seat';
            UPDATE router_ssh_hosts SET status='locked' WHERE id='old-host';",
        )
        .unwrap();
        assert_eq!(rail("share_market_seats", "old-seat"), "legacy_provider");
        assert_eq!(rail("router_ssh_hosts", "old-host"), "legacy_provider");
        conn.execute_batch(
            "UPDATE share_market_seats SET daily_rate_minor=100 WHERE id='old-seat';
            UPDATE router_ssh_hosts SET daily_rate_minor=100 WHERE id='old-host';",
        )
        .unwrap();
        assert_eq!(rail("share_market_seats", "old-seat"), "platform_wallet");
        assert_eq!(rail("router_ssh_hosts", "old-host"), "platform_wallet");
        upgrade_schema_through(&conn, 82);
    }

    #[test]
    fn migration_81_restores_only_active_users_with_valid_unrevoked_email_sessions() {
        let conn = memory_connection();
        install_schema_through(&conn, 80);
        let now = Utc::now();
        let future = (now + chrono::Duration::days(1)).to_rfc3339();
        let past = (now - chrono::Duration::days(1)).to_rfc3339();
        for id in [
            "valid",
            "client",
            "revoked",
            "expired",
            "blocked",
            "email-only",
            "api-only",
            "already",
        ] {
            conn.execute("INSERT INTO users(id,email_normalized,status,created_at,last_login_at) VALUES(?1,?2,?3,?4,?4)",
                params![id,format!("{id}@example.test"),if id=="blocked" {"blocked"} else {"active"},past]).unwrap();
            if !matches!(id, "email-only" | "api-only") {
                conn.execute("INSERT INTO user_sessions(id,user_id,auth_source_kind,auth_source_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at,revoked_at,created_at,last_used_at)
                    VALUES(?1,?1,?2,'source',?1,?1,?3,?4,?5,?3,?3)",
                    params![id,if id=="client" {"client_installation"} else {"auth_device"},past,if id=="expired" {&past} else {&future},(id=="revoked").then_some(&past)]).unwrap();
            }
        }
        conn.execute(
            "UPDATE users SET email_verified_at='2020-01-01T00:00:00Z' WHERE id='already'",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO user_api_tokens(id,user_id,name,token_hash,token_prefix,scopes_json,created_at) VALUES('api','api-only','default','api','api','[]',?1)",params![past]).unwrap();
        // Consumed challenges may already have been pruned. Sessions suffice.
        apply(&conn).unwrap();
        for id in ["valid", "client", "already"] {
            assert!(
                conn.query_row(
                    "SELECT email_verified_at IS NOT NULL FROM users WHERE id=?1",
                    params![id],
                    |r| r.get::<_, bool>(0)
                )
                .unwrap()
            );
        }
        for id in ["revoked", "expired", "blocked", "email-only", "api-only"] {
            assert!(
                !conn
                    .query_row(
                        "SELECT email_verified_at IS NOT NULL FROM users WHERE id=?1",
                        params![id],
                        |r| r.get::<_, bool>(0)
                    )
                    .unwrap(),
                "{id}"
            );
        }
        assert_eq!(
            conn.query_row(
                "SELECT email_verified_at FROM users WHERE id='already'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "2020-01-01T00:00:00Z"
        );
        assert!(
            !conn
                .query_row(
                    "SELECT enabled FROM market_c2c_policy WHERE id=1",
                    [],
                    |r| r.get::<_, bool>(0)
                )
                .unwrap()
        );
        apply(&conn).unwrap();
    }

    #[test]
    fn migration_80_requires_explicit_publication_and_preserves_private_quote_evidence() {
        let conn = memory_connection();
        install_schema_through(&conn, 79);
        let at = "2026-10-23T12:00:00Z";
        for user in ["seller", "buyer"] {
            conn.execute("INSERT INTO users(id,email_normalized,status,email_verified_at,created_at,last_login_at)
                VALUES(?1,?2,'active',?3,?3,?3)",params![user,format!("{user}@example.test"),at]).unwrap();
        }
        crate::market_wallet::credit_verified_topup_tx(
            &conn,
            "seller",
            "old-topup",
            20000,
            "receipt",
            at,
        )
        .unwrap();
        conn.execute("INSERT INTO market_c2c_sellers(user_id,version,enabled,display_name,contact,payment_method,payment_details,currency,price_bps,min_minor,max_minor,heartbeat_at,created_at,updated_at)
            VALUES('seller',4,1,'Old name','PRIVATE CONTACT','Bank','PRIVATE ACCOUNT','USD',10000,100,10000,?1,?1,?1)",params![at]).unwrap();
        conn.execute("INSERT INTO market_c2c_quotes(id,buyer_id,seller_id,seller_version,policy_version,credit_minor,pay_minor,currency,fx_micros,price_bps,seller_name,contact,payment_method,payment_details,payment_minutes,expires_at,created_at)
            VALUES('old-quote','buyer','seller',4,1,1000,1000,'USD',1000000,10000,'Old name','PRIVATE CONTACT','Bank','PRIVATE ACCOUNT',30,?1,?1)",params![at]).unwrap();
        let amount = crate::market_wallet::units_from_minor(1000).unwrap();
        let hold = crate::market_wallet::reserve_wallet_tx(
            &conn,
            "seller",
            "c2c_order",
            "old-order",
            "c2c",
            amount,
            None,
            at,
        )
        .unwrap();
        conn.execute("INSERT INTO market_c2c_orders(id,quote_id,buyer_id,seller_id,idempotency_key,amount_units,hold_id,status,terms_version,payment_deadline,created_ip,created_at,updated_at)
            VALUES('old-order','old-quote','buyer','seller','old-key',?1,?2,'awaiting_payment',1,?3,'127.0.0.1',?3,?3)",params![amount,hold,at]).unwrap();
        let before = crate::market_wallet::wallet_snapshot_tx(&conn, "seller").unwrap();
        // Unfinished C2C orders block migration 142, so stop just before it.
        upgrade_schema_through(&conn, C2C_RETIREMENT_VERSION - 1);
        let after = crate::market_wallet::wallet_snapshot_tx(&conn, "seller").unwrap();
        assert_eq!(
            (before.posted_units, before.held_units, before.version),
            (after.posted_units, after.held_units, after.version)
        );
        let (enabled,version,name,description):(bool,i64,String,String)=conn.query_row("SELECT enabled,version,display_name,description FROM market_c2c_sellers WHERE user_id='seller'",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
        assert!(!enabled);
        assert_eq!(version, 5);
        assert!(name.starts_with("C2C-"));
        assert_eq!(description, "");
        for column in ["contact", "payment_method", "payment_details"] {
            let present: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM pragma_table_info('market_c2c_sellers') WHERE name = ?1",
                    params![column],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(present, 0, "retired seller field remains: {column}");
        }
        let frozen:(String,String,String,String,String)=conn.query_row("SELECT q.seller_name,q.contact,q.payment_details,q.description,o.status FROM market_c2c_quotes q JOIN market_c2c_orders o ON o.quote_id=q.id",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).unwrap();
        assert_eq!(
            frozen,
            (
                "Old name".into(),
                "PRIVATE CONTACT".into(),
                "PRIVATE ACCOUNT".into(),
                "".into(),
                "awaiting_payment".into()
            )
        );
        assert!(
            conn.execute(
                "UPDATE market_c2c_quotes SET description='rewrite' WHERE id='old-quote'",
                []
            )
            .is_err()
        );
        assert!(
            conn.execute("DELETE FROM market_c2c_quotes WHERE id='old-quote'", [])
                .is_err()
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
        crate::market_wallet::reconcile_wallet_tx(&conn, "seller").unwrap();
    }

    #[test]
    fn migration_79_retires_external_payouts_without_rewriting_wallets_or_history() {
        let conn = memory_connection();
        install_schema_through(&conn, 78);
        let at = "2026-10-22T00:00:00Z";
        conn.execute("INSERT INTO users(id,email_normalized,status,email_verified_at,created_at,last_login_at)
            VALUES('user','user@example.test','active',?1,?1,?1)",params![at]).unwrap();
        crate::market_wallet::credit_verified_topup_tx(&conn, "user", "topup", 1234, "receipt", at)
            .unwrap();
        conn.execute("INSERT INTO market_payout_destinations(id,provider_user_id,version,asset_code,network,address,usable_at,created_at)
            VALUES('old-address','user',1,'USDT','tron','historical-address',?1,?1)",params![at]).unwrap();
        let before = crate::market_wallet::wallet_snapshot_tx(&conn, "user").unwrap();
        let journals: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM market_journal_transactions",
                [],
                |r| r.get(0),
            )
            .unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        let after = crate::market_wallet::wallet_snapshot_tx(&conn, "user").unwrap();
        assert_eq!(
            (before.posted_units, before.held_units, before.version),
            (after.posted_units, after.held_units, after.version)
        );
        assert_eq!(
            journals,
            conn.query_row(
                "SELECT COUNT(*) FROM market_journal_transactions",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap()
        );
        assert_eq!(
            conn.query_row(
                "SELECT address FROM market_payout_destinations WHERE id='old-address'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "historical-address"
        );
        assert!(conn.execute("INSERT INTO market_payout_destinations(id,provider_user_id,version,asset_code,network,address,usable_at,created_at)
            VALUES('new-address','user',2,'USDT','tron','new-address',?1,?1)",params![at]).is_err());
        assert!(conn.execute("INSERT INTO market_payout_requests(id,provider_user_id,destination_id,idempotency_key,request_fingerprint,amount_units,status,created_at,updated_at)
            VALUES('new-request','user','old-address','key','fingerprint',1,'requested',?1,?1)",params![at]).is_err());
        assert!(conn.execute("INSERT INTO market_payout_address_challenges(id,provider_user_id,network,address,code_sha256,expires_at,created_at)
            VALUES('challenge','user','tron','address','hash',?1,?1)",params![at]).is_err());
    }
    #[test]
    fn migration_78_adds_c2c_without_rewriting_existing_wallet_credit() {
        let conn = memory_connection();
        install_schema_through(&conn, 77);
        let time = "2026-10-22T00:00:00Z";
        conn.execute("INSERT INTO users(id,email_normalized,status,email_verified_at,created_at,last_login_at) VALUES('c2c-upgrade','c2c-upgrade@example.test','active',?1,?1,?1)", params![time]).unwrap();
        crate::market_wallet::credit_verified_topup_tx(
            &conn,
            "c2c-upgrade",
            "upgrade-topup",
            1234,
            "upgrade-receipt",
            time,
        )
        .unwrap();
        let before = crate::market_wallet::wallet_snapshot_tx(&conn, "c2c-upgrade").unwrap();
        let journals: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM market_journal_transactions",
                [],
                |r| r.get(0),
            )
            .unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        let after = crate::market_wallet::wallet_snapshot_tx(&conn, "c2c-upgrade").unwrap();
        assert_eq!(
            (before.posted_units, before.held_units, before.version),
            (after.posted_units, after.held_units, after.version)
        );
        assert_eq!(
            journals,
            conn.query_row(
                "SELECT COUNT(*) FROM market_journal_transactions",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap()
        );
        assert_eq!(
            conn.query_row("SELECT admission_minor FROM market_c2c_policy", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            10000
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM market_c2c_orders", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert!(
            !conn
                .query_row(
                    "SELECT enabled FROM market_c2c_policy WHERE id=1",
                    [],
                    |r| r.get::<_, bool>(0)
                )
                .unwrap()
        );
    }

    #[test]
    fn migration_94_stores_home_entry_without_marking_existing_users_seen() {
        // These archived preference columns remain intact after the feature's
        // retirement. Test the migration itself, not removed runtime behavior.
        let conn = memory_connection();
        install_schema_through(&conn, 93);
        conn.execute(
            "INSERT INTO users(id,email_normalized,created_at,last_login_at)
            VALUES('empty-user','empty@example.com','now','now')",
            [],
        )
        .unwrap();
        apply(&conn).unwrap();
        let fresh: (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT home_entry,home_entry_source FROM users WHERE id='empty-user'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(fresh, (None, None));
        conn.execute("UPDATE users SET home_entry='client-market',home_entry_source='choice' WHERE id='empty-user'", []).unwrap();
        apply(&conn).unwrap();
        let saved: (String, String) = conn
            .query_row(
                "SELECT home_entry,home_entry_source FROM users WHERE id='empty-user'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(saved, ("client-market".into(), "choice".into()));
        assert!(
            conn.execute(
                "UPDATE users SET home_entry='elsewhere' WHERE id='empty-user'",
                []
            )
            .is_err()
        );
    }

    #[test]
    fn installs_and_reopens_fresh_baseline() {
        let conn = memory_connection();
        apply(&conn).expect("install baseline");
        apply(&conn).expect("reopen matching baseline");

        let table_count = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count baseline tables");
        assert_eq!(table_count, CURRENT_SCHEMA_TABLE_COUNT);
        let removed_client_recovery_table_count = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name = 'client_market_recovery_state'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count removed Client recovery tables");
        assert_eq!(removed_client_recovery_table_count, 0);
        let cleanup_retry_table_count = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name = 'client_market_cleanup_retry_state'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count Client cleanup retry tables");
        assert_eq!(cleanup_retry_table_count, 0);
        let recovery_cursor_table_count = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name = 'share_request_log_recovery_cursors'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count Share request log recovery cursor tables");
        assert_eq!(recovery_cursor_table_count, 1);
        let legacy_profile_table_count = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name = 'user_profiles'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count legacy profile tables");
        assert_eq!(legacy_profile_table_count, 0);
        let versions = conn
            .prepare("SELECT version, checksum FROM schema_migrations ORDER BY version")
            .expect("prepare migration history")
            .query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })
            .expect("query migration history")
            .collect::<Result<Vec<_>, _>>()
            .expect("read migration history");
        assert_eq!(versions.len(), MIGRATIONS.len() + 1);
        assert_eq!(versions[0], (1, migration_checksum(BASELINE_SQL)));
        assert_eq!(versions[1], (2, migration_checksum(MIGRATIONS[0].1)));
        assert_eq!(versions[2], (3, migration_checksum(MIGRATIONS[1].1)));
        assert_eq!(versions[3], (4, migration_checksum(MIGRATIONS[2].1)));
        assert_eq!(versions[4], (5, migration_checksum(MIGRATIONS[3].1)));
        assert_eq!(versions[5], (6, migration_checksum(MIGRATIONS[4].1)));
        assert_eq!(versions[6], (7, migration_checksum(MIGRATIONS[5].1)));
        assert_eq!(versions[7], (8, migration_checksum(MIGRATIONS[6].1)));
        assert_eq!(versions[8], (9, migration_checksum(MIGRATIONS[7].1)));
        assert_eq!(versions[9], (10, migration_checksum(MIGRATIONS[8].1)));
        assert_eq!(versions[10], (11, migration_checksum(MIGRATIONS[9].1)));
        assert_eq!(versions[11], (12, migration_checksum(MIGRATIONS[10].1)));
        assert_eq!(versions[12], (13, migration_checksum(MIGRATIONS[11].1)));
        assert_eq!(versions[13], (14, migration_checksum(MIGRATIONS[12].1)));
        assert_eq!(versions[14], (15, migration_checksum(MIGRATIONS[13].1)));
        assert_eq!(versions[15], (16, migration_checksum(MIGRATIONS[14].1)));
        assert_eq!(versions[16], (17, migration_checksum(MIGRATIONS[15].1)));
        assert_eq!(versions[17], (18, migration_checksum(MIGRATIONS[16].1)));
        assert_eq!(versions[18], (19, migration_checksum(MIGRATIONS[17].1)));
        assert_eq!(versions[19], (20, migration_checksum(MIGRATIONS[18].1)));
        assert_eq!(versions[20], (21, migration_checksum(MIGRATIONS[19].1)));
        assert_eq!(versions[21], (22, migration_checksum(MIGRATIONS[20].1)));
        assert_eq!(versions[22], (23, migration_checksum(MIGRATIONS[21].1)));
        assert_eq!(versions[23], (24, migration_checksum(MIGRATIONS[22].1)));
        assert_eq!(versions[24], (25, migration_checksum(MIGRATIONS[23].1)));
        assert_eq!(versions[25], (26, migration_checksum(MIGRATIONS[24].1)));
        assert_eq!(versions[26], (27, migration_checksum(MIGRATIONS[25].1)));
        assert_eq!(versions[27], (28, migration_checksum(MIGRATIONS[26].1)));
        assert_eq!(versions[28], (29, migration_checksum(MIGRATIONS[27].1)));
        assert_eq!(versions[29], (30, migration_checksum(MIGRATIONS[28].1)));
        assert_eq!(versions[30], (31, migration_checksum(MIGRATIONS[29].1)));
        assert_eq!(versions[31], (32, migration_checksum(MIGRATIONS[30].1)));
        assert_eq!(versions[32], (33, migration_checksum(MIGRATIONS[31].1)));
        assert_eq!(versions[33], (34, migration_checksum(MIGRATIONS[32].1)));
        assert_eq!(versions[34], (35, migration_checksum(MIGRATIONS[33].1)));
        assert_eq!(versions[35], (36, migration_checksum(MIGRATIONS[34].1)));
        assert_eq!(versions[36], (37, migration_checksum(MIGRATIONS[35].1)));
        assert_eq!(versions[37], (38, migration_checksum(MIGRATIONS[36].1)));
        assert_eq!(versions[38], (39, migration_checksum(MIGRATIONS[37].1)));
        assert_eq!(versions[39], (40, migration_checksum(MIGRATIONS[38].1)));
        assert_eq!(versions[40], (41, migration_checksum(MIGRATIONS[39].1)));
    }

    /// The history assertion above is easy to forget when adding a migration
    /// (versions 14 and 15 both landed with it stale). Pin the relationship
    /// itself so the next omission fails loudly instead of silently skipping
    /// the newest entries.
    #[test]
    fn migration_history_covers_every_registered_migration() {
        let conn = memory_connection();
        apply(&conn).expect("install baseline");
        let recorded = conn
            .query_row("SELECT COUNT(*) FROM schema_migrations", [], |row| {
                row.get::<_, i64>(0)
            })
            .expect("count migration history");
        assert_eq!(recorded as usize, MIGRATIONS.len() + 1);
    }

    /// Databases in the field record this checksum for version 1; a new value
    /// here means every existing deployment would refuse to start or upgrade.
    #[test]
    fn baseline_checksum_stays_frozen() {
        assert_eq!(
            migration_checksum(BASELINE_SQL),
            "53ee1ae8055a7bf720ba8eaced5be6af2957b385017bd2cb8c2fa32e77a0e5a9",
            "schema/0001_baseline.sql is immutable; add a migration instead"
        );
    }

    #[test]
    fn migration_13_retires_recovery_state_on_an_existing_database() {
        let conn = memory_connection();
        install_baseline(&conn, &migration_checksum(BASELINE_SQL)).expect("install version 1");
        conn.execute_batch(
            "INSERT INTO provisioning_jobs (id, type, status, created_at, updated_at)
                 VALUES ('job-create', 'create', 'succeeded', 'now', 'now'),
                        ('job-recover', 'recover', 'failed', 'now', 'now');",
        )
        .expect("seed legacy provisioning jobs");

        upgrade_schema_through(&conn, 13);

        let surviving_jobs = conn
            .query_row("SELECT COUNT(*) FROM provisioning_jobs", [], |row| {
                row.get::<_, i64>(0)
            })
            .expect("count surviving jobs");
        assert_eq!(surviving_jobs, 1);
        let legacy_objects = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE name IN (
                    'client_market_recovery_state',
                    'idx_client_market_recovery_due',
                    'client_market_cleanup_recovery_state',
                    'idx_client_market_cleanup_recovery_due',
                    'provisioning_jobs_new'
                 )",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count retired schema objects");
        assert_eq!(legacy_objects, 0);
        for index in [
            "idx_provisioning_jobs_client",
            "idx_provisioning_jobs_host",
            "idx_provisioning_jobs_active_host",
            "idx_provisioning_jobs_batch_status",
            "idx_provisioning_jobs_running_lease",
        ] {
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master
                     WHERE type = 'index' AND tbl_name = 'provisioning_jobs' AND name = ?1)",
                    params![index],
                    |row| row.get(0),
                )
                .expect("inspect rebuilt job index");
            assert!(
                exists,
                "migration 13 index {index} is missing after upgrade"
            );
        }
        let error = conn
            .execute(
                "INSERT INTO provisioning_jobs
                    (id, type, status, created_at, updated_at)
                 VALUES ('job-recover-2', 'recover', 'pending', 'now', 'now')",
                [],
            )
            .expect_err("migrated databases must reject recovery jobs too");
        assert!(error.to_string().contains("CHECK constraint failed"));
    }

    #[test]
    fn migration_15_installs_channel_neutral_notification_contract() {
        let conn = memory_connection();
        apply(&conn).expect("install final schema");
        for table in [
            "notification_deliveries",
            "notification_delivery_items",
            "notification_delivery_attempts",
            "user_notification_channels",
            "telegram_bot_runtime",
            "telegram_bind_tokens",
            "telegram_inbound_updates",
            "telegram_poll_cursors",
        ] {
            let exists = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    params![table],
                    |row| row.get::<_, i64>(0),
                )
                .expect("inspect notification table");
            assert_eq!(exists, 1, "missing {table}");
        }
        for legacy in ["email_delivery_batches", "email_delivery_batch_items"] {
            let exists = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    params![legacy],
                    |row| row.get::<_, i64>(0),
                )
                .expect("inspect legacy notification table");
            assert_eq!(exists, 0, "legacy table {legacy} must be retired");
        }
    }

    #[test]
    fn migration_16_installs_user_notification_channel_checks() {
        let conn = memory_connection();
        apply(&conn).expect("install final schema");
        let exists = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name = 'user_notification_channel_checks'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("inspect user notification channel checks");
        assert_eq!(exists, 1);
        conn.execute(
            "INSERT INTO user_notification_channel_checks (
                id, channel, config_fingerprint, status, actor_email, tested_at
             ) VALUES ('check-valid', 'telegram', ?1, 'success', 'admin@example.com', 'now')",
            params!["a".repeat(64)],
        )
        .expect("accept a fingerprint-scoped channel check");
        let invalid = conn.execute(
            "INSERT INTO user_notification_channel_checks (
                id, channel, config_fingerprint, status, actor_email, tested_at
             ) VALUES ('check-invalid', 'telegram', 'old-bot', 'success',
                       'admin@example.com', 'now')",
            [],
        );
        assert!(
            invalid.is_err(),
            "channel checks must carry a SHA-256 fingerprint"
        );
    }

    #[test]
    fn migration_17_installs_telegram_failure_diagnostics() {
        let conn = memory_connection();
        apply(&conn).expect("install final schema");
        for (table, columns) in [
            (
                "telegram_bot_runtime",
                [
                    "transport_status",
                    "last_failure_code",
                    "last_failure_hint",
                    "last_failure_details_json",
                    "last_failure_at",
                ]
                .as_slice(),
            ),
            (
                "user_notification_channel_checks",
                ["failure_code", "failure_hint", "failure_details_json"].as_slice(),
            ),
        ] {
            for column in columns {
                let exists = conn
                    .query_row(
                        &format!(
                            "SELECT COUNT(*) FROM pragma_table_info('{table}') WHERE name = ?1"
                        ),
                        params![column],
                        |row| row.get::<_, i64>(0),
                    )
                    .expect("inspect Telegram diagnostic column");
                assert_eq!(exists, 1, "missing {table}.{column}");
            }
        }
    }

    /// Delivery is single-select: the schema, not just the write path, refuses
    /// to leave a user with two selected channels.
    #[test]
    fn migration_18_enforces_a_single_selected_channel_per_user() {
        let conn = memory_connection();
        apply(&conn).expect("install final schema");
        conn.execute_batch(
            "INSERT INTO users (id, email_normalized, created_at, last_login_at)
             VALUES ('user-single', 'single@example.com', 'now', 'now');
             INSERT INTO user_notification_channels
                (user_id, channel, enabled, state, target, revision, created_at, updated_at)
             VALUES ('user-single', 'email', 1, 'ready', 'single@example.com', 1, 'now', 'now');",
        )
        .expect("seed the default email selection");

        let conflict = conn
            .execute(
                "INSERT INTO user_notification_channels
                    (user_id, channel, enabled, state, target, provider_identity,
                     revision, created_at, updated_at)
                 VALUES ('user-single', 'telegram', 1, 'ready', '4242', 'bot-1', 1, 'now', 'now')",
                [],
            )
            .expect_err("two selected channels must be impossible");
        assert!(conflict.to_string().contains("UNIQUE constraint failed"));

        // Deselecting first is always allowed, and an unselected row does not
        // participate in the constraint at all.
        conn.execute_batch(
            "UPDATE user_notification_channels SET enabled = 0
              WHERE user_id = 'user-single' AND channel = 'email';
             INSERT INTO user_notification_channels
                (user_id, channel, enabled, state, target, provider_identity,
                 revision, created_at, updated_at)
             VALUES ('user-single', 'telegram', 1, 'ready', '4242', 'bot-1', 1, 'now', 'now');",
        )
        .expect("switching the selection stays possible");
    }

    #[test]
    fn migration_15_normalizes_extensible_user_channels() {
        let conn = memory_connection();
        apply(&conn).expect("install baseline");
        conn.execute_batch(
            "INSERT INTO users (id, email_normalized, created_at, last_login_at)
             VALUES ('user-a', 'a@example.com', 'now', 'now'),
                    ('user-b', 'b@example.com', 'now', 'now');",
        )
        .expect("seed users");

        conn.execute_batch(
            "INSERT INTO user_notification_channels
                (user_id, channel, enabled, state, target, provider_identity,
                 revision, verified_at, created_at, updated_at)
             VALUES ('user-a', 'telegram', 1, 'ready', '4242', 'bot-1', 1, 'now', 'now', 'now');",
        )
        .expect("bind the first account");
        let conflict = conn
            .execute(
                "INSERT INTO user_notification_channels
                    (user_id, channel, enabled, state, target, provider_identity,
                     revision, verified_at, created_at, updated_at)
                 VALUES ('user-b', 'telegram', 1, 'ready', '4242', 'bot-1', 1, 'now', 'now', 'now')",
                [],
            )
            .expect_err("a chat must not back two accounts");
        assert!(conflict.to_string().contains("UNIQUE constraint failed"));

        conn.execute(
            "INSERT INTO user_notification_channels
                (user_id, channel, enabled, state, target, revision, created_at, updated_at)
             VALUES ('user-b', 'matrix', 0, 'unbound', NULL, 1, 'now', 'now')",
            [],
        )
        .expect("schema permits future registered channels without a migration");
    }

    #[test]
    fn migration_13_provisioning_jobs_only_accept_explicit_create_or_cleanup_work() {
        let conn = memory_connection();
        install_schema_through(&conn, 13);

        let error = conn
            .execute(
                "INSERT INTO provisioning_jobs
                    (id, type, status, created_at, updated_at)
                 VALUES ('job-recover', 'recover', 'pending', 'now', 'now')",
                [],
            )
            .expect_err("automatic recovery jobs must be rejected");
        assert!(error.to_string().contains("CHECK constraint failed"));
    }

    #[test]
    fn rejects_unmanaged_nonempty_database() {
        let conn = memory_connection();
        conn.execute_batch("CREATE TABLE legacy_data (id INTEGER PRIMARY KEY);")
            .expect("create legacy fixture");
        let error = apply(&conn).expect_err("legacy database must be rejected");
        assert!(
            error
                .to_string()
                .contains("legacy database migration is unsupported")
        );
    }

    #[test]
    fn rejects_modified_baseline_checksum() {
        let conn = memory_connection();
        apply(&conn).expect("install baseline");
        conn.execute(
            "UPDATE schema_migrations SET checksum = 'modified' WHERE version = 1",
            [],
        )
        .expect("modify checksum fixture");
        let error = apply(&conn).expect_err("checksum mismatch must be rejected");
        assert!(error.to_string().contains("checksum mismatch"));
    }

    #[test]
    fn upgrades_a_valid_baseline_with_pending_migrations() {
        let conn = memory_connection();
        install_baseline(&conn, &migration_checksum(BASELINE_SQL)).expect("install version 1");
        check_compatibility(&conn).expect("version 1 is compatible with this binary");
        apply(&conn).expect("apply pending migration");
        let index_count = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'index' AND name IN (
                    'idx_market_credit_accounts_buyer_currency_updated',
                    'idx_market_credit_accounts_supplier_currency_updated'
                 )",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count market credit indexes");
        assert_eq!(index_count, 2);
    }

    #[test]
    fn migration_56_preserves_signed_channels_and_requeues_uncredited_orders() {
        let conn = memory_connection();
        install_schema_through(&conn, 55);
        conn.execute(
            "INSERT INTO market_payment_channels
             (id, gateway_kind, display_name, enabled, current_revision, created_at, updated_at)
             VALUES ('channel', 'dujiaopay', 'Gateway', 1, 1, '2026-10-01', '2026-10-01')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_payment_channel_revisions
             (channel_id, revision, merchant_id, merchant_fingerprint, api_key_id,
              api_secret_ciphertext, api_secret_nonce, webhook_secret_ciphertext,
              webhook_secret_nonce, key_version, verified_at, created_at)
             VALUES ('channel', 1, 'merchant', 'fingerprint', 'key',
                     'api-cipher', 'api-nonce', 'webhook-cipher', 'webhook-nonce',
                     1, '2026-10-01', '2026-10-01')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_topup_orders
             (id, user_id, channel_id, channel_revision, merchant_fingerprint,
              merchant_order_id, idempotency_key, request_fingerprint, amount_minor,
              status, created_at, updated_at)
             VALUES ('order', 'buyer', 'channel', 1, 'fingerprint',
                     'router-00000000000000000000000000000001', 'request-key',
                     'channel:100', 100, 'pending', '2026-10-01', '2026-10-02')",
            [],
        )
        .unwrap();
        apply(&conn).unwrap();
        let mode: String = conn
            .query_row(
                "SELECT webhook_mode FROM market_payment_channel_revisions
             WHERE channel_id = 'channel' AND revision = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(mode, "signed");
        let schedule: (String, i64) = conn
            .query_row(
                "SELECT next_reconcile_at, reconcile_hint_pending FROM market_topup_orders
             WHERE id = 'order'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(schedule, ("2026-10-02".into(), 0));
    }

    #[test]
    fn migration_57_keeps_existing_channels_and_bound_orders() {
        let conn = memory_connection();
        install_schema_through(&conn, 56);
        conn.execute(
            "INSERT INTO market_payment_channels
             (id, gateway_kind, display_name, enabled, current_revision, created_at, updated_at)
             VALUES ('channel', 'dujiaopay', 'Gateway', 1, 1, '2026-10-01', '2026-10-01')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_payment_channel_revisions
             (channel_id, revision, merchant_id, merchant_fingerprint, api_key_id,
              api_secret_ciphertext, api_secret_nonce, webhook_secret_ciphertext,
              webhook_secret_nonce, key_version, verified_at, created_at)
             VALUES ('channel', 1, 'merchant', 'fingerprint', 'key', 'api-cipher',
                     'api-nonce', 'webhook-cipher', 'webhook-nonce', 1,
                     '2026-10-01', '2026-10-01')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_topup_orders
             (id, user_id, channel_id, channel_revision, merchant_fingerprint,
              merchant_order_id, idempotency_key, request_fingerprint, amount_minor,
              status, created_at, updated_at)
             VALUES ('order', 'buyer', 'channel', 1, 'fingerprint',
                     'router-00000000000000000000000000000001', 'request-key',
                     'channel:100', 100, 'pending', '2026-10-01', '2026-10-02')",
            [],
        )
        .unwrap();
        apply(&conn).unwrap();
        let (version, archived_at, verified_at, reverify_required): (i64, Option<String>, Option<String>, i64) = conn
            .query_row("SELECT version, archived_at, webhook_verified_at, api_reverify_required FROM market_payment_channels WHERE id = 'channel'",
                [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))).unwrap();
        assert_eq!(version, 1);
        assert!(archived_at.is_none());
        assert!(verified_at.is_none());
        assert_eq!(reverify_required, 0);
        let revision: i64 = conn
            .query_row(
                "SELECT channel_revision FROM market_topup_orders WHERE id = 'order'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(revision, 1);
    }

    fn install_schema_through(conn: &Connection, version: i64) {
        let latest = MIGRATIONS.last().map(|(version, _)| *version).unwrap_or(1);
        assert!((1..=latest).contains(&version));
        install_baseline(conn, &migration_checksum(BASELINE_SQL)).expect("install baseline");
        upgrade_schema_through(conn, version);
    }

    fn upgrade_schema_through(conn: &Connection, version: i64) {
        let current: i64 = conn
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .unwrap();
        for (migration_version, sql) in MIGRATIONS
            .iter()
            .copied()
            .filter(|(v, _)| *v > current && *v <= version)
        {
            if migration_version == LEGACY_TOKEN_MARKET_PHYSICAL_RETIREMENT_VERSION {
                validate_legacy_token_market_archive(conn)
                    .expect("validate legacy Token Market archive");
            }
            if migration_version == C2C_RETIREMENT_VERSION {
                validate_c2c_retirement(conn).expect("validate C2C retirement");
            }
            conn.execute_batch(sql)
                .unwrap_or_else(|error| panic!("apply migration {migration_version}: {error}"));
            if migration_version == LEGACY_TOKEN_MARKET_RETIREMENT_VERSION {
                populate_legacy_token_market_archive_checksums(conn)
                    .expect("finalize legacy Token Market archive");
                ensure_legacy_token_market_archive_is_read_only(conn)
                    .expect("lock legacy Token Market archive");
            }
            conn.execute(
                "INSERT INTO schema_migrations (version, checksum, applied_at)
                 VALUES (?1, ?2, 'test')",
                params![migration_version, migration_checksum(sql)],
            )
            .unwrap_or_else(|error| panic!("record migration {migration_version}: {error}"));
        }
    }

    #[test]
    fn earning_conversion_upgrade_preserves_ledger_and_only_adds_new_capabilities() {
        let conn = memory_connection();
        install_schema_through(&conn, 76);
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        crate::market_wallet::credit_verified_topup_tx(
            &conn,
            "buyer",
            "upgrade-credit",
            100,
            "receipt",
            "2026-10-01T00:00:00Z",
        )
        .unwrap();
        crate::market_finance::record_metered_delivery_tx(
            &conn,
            "share",
            "old",
            "legacy-delivery",
            "buyer",
            "provider",
            "2026-10-01T00:00:00Z",
            "2026-10-01T00:00:01Z",
            86400,
            "2026-10-01T00:00:01Z",
        )
        .unwrap();
        let before = crate::market_wallet::wallet_snapshot_tx(&conn, "buyer").unwrap();
        let posting_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM market_journal_postings", [], |r| {
                r.get(0)
            })
            .unwrap();
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",[],|r|r.get::<_,i64>(0)).unwrap(),CURRENT_SCHEMA_TABLE_COUNT);
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM market_journal_postings", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            posting_count
        );
        assert_eq!(
            crate::market_wallet::wallet_snapshot_tx(&conn, "buyer")
                .unwrap()
                .posted_units,
            before.posted_units
        );
        assert_eq!(
            conn.query_row(
                "SELECT SUM(converted_units) FROM market_provider_earning_lots",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert!(
            !conn
                .query_row(
                    "SELECT earnings_conversions_paused FROM market_wallet_policy WHERE id=1",
                    [],
                    |r| r.get::<_, bool>(0)
                )
                .unwrap()
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
        let plan=conn.prepare("EXPLAIN QUERY PLAN SELECT * FROM market_provider_earning_lots WHERE provider_user_id=?1 AND disputed=0 ORDER BY unlock_at,id")
            .unwrap().query_map(params!["provider"],|r|r.get::<_,String>(3)).unwrap().collect::<Result<Vec<_>,_>>().unwrap();
        assert!(
            plan.iter()
                .any(|line| line.contains("idx_market_earning_conversion_candidates"))
        );
        let plan=conn.prepare("EXPLAIN QUERY PLAN SELECT * FROM market_earning_conversion_allocations WHERE earning_lot_id=?1")
            .unwrap().query_map(params!["lot"],|r|r.get::<_,String>(3)).unwrap().collect::<Result<Vec<_>,_>>().unwrap();
        assert!(
            plan.iter()
                .any(|line| line.contains("idx_market_earning_conversion_allocations_lot"))
        );
    }

    #[test]
    fn wallet_policy_upgrade_preserves_sealed_journals_and_payment_views() {
        let conn = memory_connection();
        install_schema_through(&conn, 74);
        let journal = crate::market_wallet::post_journal_tx(
            &conn,
            "test",
            "old",
            "credit",
            "old",
            &[
                crate::market_wallet::Posting {
                    kind: "owner_clearing",
                    subject_id: "owner",
                    signed_units: 86400,
                },
                crate::market_wallet::Posting {
                    kind: "wallet_available",
                    subject_id: "user",
                    signed_units: -86400,
                },
            ],
            "2026-10-01",
        )
        .unwrap();
        conn.execute_batch("INSERT INTO market_payment_channels (id, gateway_kind, display_name, current_revision, created_at, updated_at)
          VALUES ('upgrade-channel', 'dujiaopay', 'Upgrade', 1, 't', 't');
          INSERT INTO market_payment_channel_revisions (channel_id, revision, merchant_id, merchant_fingerprint, api_key_id, api_secret_ciphertext, api_secret_nonce, webhook_secret_ciphertext, webhook_secret_nonce, key_version, created_at)
          VALUES ('upgrade-channel', 1, 'm', 'm', 'k', 'c', 'n', 'c', 'n', 1, 't');
          INSERT INTO market_topup_orders (id, user_id, channel_id, channel_revision, merchant_fingerprint, merchant_order_id, idempotency_key, request_fingerprint, amount_minor, status, created_at, updated_at)
          VALUES ('upgrade-order', 'user', 'upgrade-channel', 1, 'm', 'upgrade-merchant', 'upgrade-idem', 'fp', 1, 'credited', 't', 't');").unwrap();
        conn.execute("INSERT INTO market_topup_owner_actions (id, order_id, action, actor_user_id, amount_minor, evidence_reference, reason_code, journal_id, created_at)
          VALUES ('upgrade-action', 'upgrade-order', 'credit_manual_claim', 'owner', 1, 'evidence', 'verified', ?1, 't')", params![journal.id]).unwrap();
        apply(&conn).unwrap();
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM market_topup_owner_actions WHERE id = 'upgrade-action' AND evidence_reference = 'evidence'", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM market_journal_postings WHERE journal_id = ?1",
                params![journal.id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            2
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM market_journal_seals WHERE journal_id = ?1",
                params![journal.id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        for view in [
            "market_verified_topup_evidence",
            "market_topup_credit_journal_evidence",
            "market_verified_wallet_transfer_evidence",
        ] {
            conn.query_row(&format!("SELECT COUNT(*) FROM {view}"), [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap();
        }
        assert!(
            conn.execute(
                "UPDATE market_journal_postings SET signed_units = 1 WHERE journal_id = ?1",
                params![journal.id]
            )
            .is_err()
        );
        assert!(
            conn.execute(
                "DELETE FROM market_journal_postings WHERE journal_id = ?1",
                params![journal.id]
            )
            .is_err()
        );
        assert!(conn.execute("INSERT INTO market_journal_postings VALUES ('extra', ?1, 'owner_clearing', 'owner', 'USD', 1, 't')", params![journal.id]).is_err());
        let mut check = conn.prepare("PRAGMA foreign_key_check").unwrap();
        assert!(
            check
                .query_map([], |r| r.get::<_, String>(0))
                .unwrap()
                .next()
                .is_none()
        );
    }

    #[test]
    fn commission_upgrade_preserves_populated_ledger_lots_and_views() {
        let conn = memory_connection();
        install_schema_through(&conn, 75);
        let tables_before: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tables_before, 212);
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        let journal = crate::market_wallet::post_journal_tx(
            &conn,
            "upgrade",
            "old-delivery",
            "earn",
            "old-delivery",
            &[
                crate::market_wallet::Posting {
                    kind: "owner_clearing",
                    subject_id: "owner",
                    signed_units: 86_400,
                },
                crate::market_wallet::Posting {
                    kind: "provider_pending",
                    subject_id: "provider",
                    signed_units: -86_400,
                },
            ],
            "2026-10-01T00:00:00Z",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_delivery_slices
            (id, contract_kind, contract_id, source_kind, source_id, started_at, ended_at,
             amount_units, debit_journal_id, earning_journal_id, created_at)
            VALUES ('old-slice', 'share', 'old-contract', 'old', 'old',
             '2026-10-01T00:00:00Z', '2026-10-01T00:00:01Z', 86400, ?1, ?1, 't')",
            params![journal.id],
        )
        .unwrap();
        conn.execute_batch(
            "INSERT INTO market_provider_earning_lots
            (id, delivery_slice_id, provider_user_id, buyer_user_id, amount_units,
             reversed_units, unlocked_units, held_units, paid_units,
             buyer_debited_at, fulfilled_at, unlock_at, created_at)
            VALUES ('old-lot', 'old-slice', 'provider', 'buyer', 86400,
                    8640, 43200, 8640, 8640, 't', 't', 't', 't');",
        )
        .unwrap();
        let postings = |conn: &Connection| {
            conn.prepare(
                "SELECT id, journal_id, account_kind, subject_id, asset_code,
                          signed_units, created_at FROM market_journal_postings ORDER BY id",
            )
            .unwrap()
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, String>(6)?,
                ))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
        };
        let before = postings(&conn);
        apply(&conn).unwrap();
        apply(&conn).unwrap();
        let tables_after: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        // Twelve commission/conversion tables, seven C2C tables and one
        // narrowly scoped dispute-handler authorization table, plus immutable
        // session authorizations and per-channel notification deliveries.
        // Contacts add one table; exact quota attribution adds two stream tables.
        // Optional passwords add credentials, attempts, audit and notification tables.
        assert_eq!(
            tables_after - tables_before,
            CURRENT_SCHEMA_TABLE_COUNT - 212
        );
        assert_eq!(
            conn.query_row(
                "SELECT converted_units FROM market_provider_earning_lots WHERE id = 'old-lot'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        let split_lookup = conn
            .prepare("EXPLAIN QUERY PLAN SELECT 1 FROM market_commission_splits WHERE allocation_journal_id = ?1")
            .unwrap()
            .query_map(params![journal.id], |r| r.get::<_, String>(3))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert!(
            split_lookup
                .iter()
                .any(|step| step.contains("idx_market_commission_splits_journal"))
        );
        assert_eq!(before, postings(&conn));
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM market_journal_seals
            WHERE journal_id = ?1 AND posting_count = 2",
                params![journal.id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        let old: (i64, i64, i64, i64, i64, i64, i64, i64) = conn.query_row(
            "SELECT amount_units, net_amount_units, commission_units, commission_reversed_units,
                    commission_unlocked_units, reversed_units, unlocked_units, held_units + paid_units
             FROM market_provider_earning_lots WHERE id = 'old-lot'", [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?))).unwrap();
        assert_eq!(old, (86_400, 86_400, 0, 0, 0, 8_640, 43_200, 17_280));
        let views = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'view'")
            .unwrap()
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        for view in views {
            conn.query_row(&format!("SELECT COUNT(*) FROM \"{view}\""), [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap_or_else(|error| panic!("upgraded view {view}: {error}"));
        }
        assert!(
            conn.execute("UPDATE market_journal_postings SET signed_units = 1", [])
                .is_err()
        );
        assert!(
            conn.execute("DELETE FROM market_journal_postings", [])
                .is_err()
        );
        assert!(
            conn.execute(
                "INSERT INTO market_journal_postings VALUES
            ('extra', ?1, 'owner_clearing', 'owner', 'USD', 1, 't')",
                params![journal.id]
            )
            .is_err()
        );
        assert!(
            conn.execute(
                "UPDATE market_provider_earning_lots SET commission_units = 1
            WHERE id = 'old-lot'",
                []
            )
            .is_err()
        );
        crate::market_wallet::post_journal_tx(
            &conn,
            "upgrade",
            "new",
            "commission",
            "new",
            &[
                crate::market_wallet::Posting {
                    kind: "provider_pending",
                    subject_id: "provider",
                    signed_units: 1,
                },
                crate::market_wallet::Posting {
                    kind: "platform_commission_pending",
                    subject_id: "new-lot",
                    signed_units: -1,
                },
            ],
            "t",
        )
        .unwrap();
        let mut check = conn.prepare("PRAGMA foreign_key_check").unwrap();
        assert!(
            check
                .query_map([], |r| r.get::<_, String>(0))
                .unwrap()
                .next()
                .is_none()
        );
        assert_eq!(
            conn.query_row("PRAGMA legacy_alter_table", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn migrations_27_through_52_upgrade_a_version_26_database() {
        let conn = memory_connection();
        install_schema_through(&conn, 26);

        let before = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name IN (
                    'share_model_health_slots',
                    'share_model_probe_observations',
                    'share_model_probe_epochs'
                 )",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("inspect version 26 model-health tables");
        assert_eq!(before, 0);

        apply(&conn).expect("upgrade version 26 through model-health evidence schema");
        let tables = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name IN (
                    'share_model_health_slots',
                    'share_model_probe_observations',
                    'share_model_probe_epochs'
                 )",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count model-health tables after upgrade");
        assert_eq!(tables, 3);
        let evidence_columns = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('share_model_health_slots')
                 WHERE name IN (
                    'observation_id', 'probe_epoch_id', 'outcome', 'failure_domain',
                    'reason_code', 'evidence_scope', 'evidence_version'
                 )",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count model-health evidence columns after upgrade");
        assert_eq!(evidence_columns, 7);
        let upgrade_failure_columns = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('installation_upgrade_tasks')
                 WHERE name = 'failure_json'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count upgrade diagnostic columns after upgrade");
        assert_eq!(upgrade_failure_columns, 1);
        let rollout_indexes = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'index'
                   AND name = 'idx_installation_upgrade_tasks_failure_target'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count upgrade rollout indexes after upgrade");
        assert_eq!(rollout_indexes, 1);
        let bark_tables = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name IN (
                    'bark_binding_attempts', 'bark_provider_runtime'
                 )",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count Bark notification tables after upgrade");
        assert_eq!(bark_tables, 2);
        let bark_runtime_columns = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('client_notification_runtime')
                 WHERE name IN ('bark_recipient_hourly_limit', 'bark_global_hourly_limit')",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count Bark notification runtime columns after upgrade");
        assert_eq!(bark_runtime_columns, 2);
        let bark_binding_columns = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('user_notification_channels')
                 WHERE name IN ('credential_revision', 'credential_key_fingerprint')",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count Bark binding credential columns after upgrade");
        assert_eq!(bark_binding_columns, 2);
        let bark_delivery_columns = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('notification_deliveries')
                 WHERE name = 'credential_revision'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count Bark delivery credential columns after upgrade");
        assert_eq!(bark_delivery_columns, 1);
        let bark_provider_columns = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('bark_provider_runtime')
                 WHERE name IN (
                    'config_fingerprint', 'binding_config_fingerprint', 'generation', 'enabled'
                 )",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count Bark Provider fencing columns after upgrade");
        assert_eq!(bark_provider_columns, 4);
        let binding_cleanup_indexes = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'index' AND name IN (
                    'idx_bark_binding_attempts_created_at',
                    'idx_telegram_bind_tokens_created_at'
                 )",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count notification binding cleanup indexes");
        assert_eq!(binding_cleanup_indexes, 2);
        let latest_version = conn
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get::<_, i64>(0)
            })
            .expect("read upgraded schema version");
        assert_eq!(
            latest_version,
            MIGRATIONS.last().expect("latest migration").0
        );
        check_compatibility(&conn).expect("upgraded schema is compatible");
        let price_catalog_tables = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name IN (
                    'model_price_catalog',
                    'model_price_rates',
                    'model_price_aliases',
                    'share_listing_usage_rollup'
                 )",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count model price catalog tables after upgrade");
        assert_eq!(price_catalog_tables, 4);
        let alias_pk = conn
            .prepare("PRAGMA table_info('model_price_aliases')")
            .expect("prepare alias columns")
            .query_map([], |row| {
                Ok((row.get::<_, String>(1)?, row.get::<_, i64>(5)?))
            })
            .expect("query alias columns")
            .collect::<Result<Vec<_>, _>>()
            .expect("read alias columns");
        let pk_columns: Vec<&str> = alias_pk
            .iter()
            .filter(|(_, pk)| *pk > 0)
            .map(|(name, _)| name.as_str())
            .collect();
        assert_eq!(pk_columns, vec!["pattern", "match_kind"]);
    }

    #[test]
    fn migration_52_unifies_market_sources_and_keeps_public_ids_stable() {
        let conn = memory_connection();
        install_schema_through(&conn, 51);
        conn.execute_batch(
            "INSERT INTO host_provider_profiles
                (provider_id, owner_email, created_at, updated_at)
             VALUES ('legacy-host-provider', 'shared@example.com',
                     '2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z');
             INSERT INTO share_market_listings
                (id, share_id, installation_id, owner_user_id, owner_email,
                 status, created_at, updated_at)
             VALUES ('listing-shared', 'share-shared', 'installation-shared',
                     'unclaimed-owner', 'SHARED@example.com', 'active',
                     '2026-01-01T00:00:00Z', '2026-04-01T00:00:00Z');

             INSERT INTO users
                (id, email_normalized, status, created_at, last_login_at)
             VALUES ('funding-supplier', 'funding@example.com', 'active',
                     '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z');
             INSERT INTO market_prepaid_accounts
                (id, buyer_user_id, buyer_email, supplier_user_id,
                 supplier_email, currency, status, posted_balance_units,
                 held_balance_units, version, created_at, updated_at)
             VALUES ('prepaid-only', 'buyer', 'buyer@example.com',
                     'funding-supplier', 'funding@example.com', 'USD', 'open',
                     1000, 0, 1, '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z');",
        )
        .expect("seed version 51 Market Provider sources");

        apply(&conn).expect("upgrade version 51 through Market Provider registry");

        let shared: (String, String, String) = conn
            .query_row(
                "SELECT id, created_at, updated_at FROM market_provider_profiles
                 WHERE canonical_email = 'shared@example.com'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("read unified unclaimed Provider");
        assert!(shared.0.starts_with("mp_"));
        assert_eq!(shared.1, "2026-01-01T00:00:00Z");
        assert_eq!(shared.2, "2026-04-01T00:00:00Z");
        let source_ids: (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT
                    (SELECT market_provider_id FROM host_provider_profiles
                     WHERE provider_id = 'legacy-host-provider'),
                    (SELECT market_provider_id FROM share_market_listings
                     WHERE id = 'listing-shared')",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read Market Provider source bindings");
        assert_eq!(source_ids.0.as_deref(), Some(shared.0.as_str()));
        assert_eq!(source_ids.1.as_deref(), Some(shared.0.as_str()));
        let seeded_window: (String, Option<String>) = conn
            .query_row(
                "SELECT market_provider_id, ends_at
                 FROM market_provider_share_windows
                 WHERE listing_id = 'listing-shared'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read seeded Share Provider window");
        assert_eq!(seeded_window, (shared.0.clone(), None));

        assert!(
            conn.execute(
                "INSERT INTO market_provider_share_windows (
                    id, listing_id, market_provider_id, starts_at, ends_at, created_at
                 ) VALUES (
                    'invalid-window', 'listing-shared', ?1,
                    'not-a-timestamp', '2026-05-01T00:00:00Z',
                    '2026-05-01T00:00:00Z'
                 )",
                params![shared.0],
            )
            .is_err(),
            "invalid Provider window timestamps must fail closed",
        );
        assert!(
            conn.execute(
                "INSERT INTO market_provider_share_windows (
                    id, listing_id, market_provider_id, starts_at, ends_at, created_at
                 ) VALUES (
                    'reversed-window', 'listing-shared', ?1,
                    '2026-06-01T00:00:00Z', '2026-05-01T00:00:00Z',
                    '2026-05-01T00:00:00Z'
                 )",
                params![shared.0],
            )
            .is_err(),
            "reversed Provider windows must fail closed",
        );
        assert!(
            conn.execute(
                "UPDATE market_provider_share_windows
                 SET ends_at = 'not-a-timestamp'
                 WHERE listing_id = 'listing-shared'",
                [],
            )
            .is_err(),
            "Provider window timestamp updates must fail closed",
        );

        let funding_identity: (String, Option<String>) = conn
            .query_row(
                "SELECT id, user_id FROM market_provider_profiles
                 WHERE canonical_email = 'funding@example.com'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("funding-only supplier receives an identity");
        assert_eq!(funding_identity.1.as_deref(), Some("funding-supplier"));

        apply(&conn).expect("reapply current schema");
        let repeated_id: String = conn
            .query_row(
                "SELECT id FROM market_provider_profiles
                 WHERE canonical_email = 'shared@example.com'",
                [],
                |row| row.get(0),
            )
            .expect("read stable public id after repeated apply");
        assert_eq!(repeated_id, shared.0);
        let latest_version: i64 = conn
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .expect("read latest schema version");
        assert_eq!(
            latest_version,
            MIGRATIONS.last().expect("latest migration").0
        );
    }

    #[test]
    fn migrations_44_and_45_keep_only_authenticated_llm_api_errors() {
        let conn = memory_connection();
        install_schema_through(&conn, 43);
        conn.execute_batch(
            "PRAGMA foreign_keys = OFF;
             INSERT INTO share_request_error_snapshots
                (id, share_id, captured_at, status_code, method, path, body_text,
                 body_truncated, body_capture_reason)
             VALUES
                ('user', 'share-test', 'now', 429, 'POST', '/v1/messages', '', 0, 'empty_body'),
                ('probe', 'share-test', 'now', 503, 'PROBE', '/_share-router/model-health/claude', '', 0, 'empty_body'),
                ('internal', 'share-test', 'now', 503, 'GET', '/_share-router/other', '', 0, 'empty_body'),
                ('logs', 'share-test', 'now', 503, 'GET', '/_share-router/request-logs?afterSequence=1', '', 0, 'empty_body');
             UPDATE share_request_error_snapshots
                SET caller_email = 'caller@example.com'
              WHERE id = 'user';",
        )
        .expect("seed pre-migration request error snapshots");

        apply(&conn).expect("apply request source migration");

        let rows = conn
            .prepare("SELECT id, request_source FROM share_request_error_snapshots ORDER BY id")
            .expect("prepare migrated snapshots")
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .expect("query migrated snapshots")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect migrated snapshots");
        assert_eq!(rows, vec![("user".into(), "user".into())]);
    }

    #[test]
    fn migration_41_preserves_binance_poll_state_and_separates_identity_sources() {
        let conn = memory_connection();
        install_schema_through(&conn, 40);
        conn.execute_batch(
            "INSERT INTO binance_payment_accounts (
                id, supplier_user_id, binance_uid, masked_api_key,
                credential_fingerprint, credentials_ciphertext, credential_nonce,
                encryption_key_version, credential_revision, status, automation_mode,
                payment_home_region, uid_confirmed, uid_confirmation_source,
                consecutive_failures, poll_cursor_at, next_poll_at, created_at, updated_at
             ) VALUES (
                'binance-account-v40', 'supplier-v40', '100200300', 'key-***',
                'credential-fingerprint-v40', 'ciphertext-v40', 'nonce-v40',
                1, 2, 'degraded', 'enabled', 'global', 1, 'receiver_history',
                3, '2026-08-01T00:00:00Z', '2026-08-01T00:01:00Z',
                '2026-07-01T00:00:00Z', '2026-08-01T00:00:30Z'
             );
             INSERT INTO binance_pay_transactions (
                id, payment_account_id, account_credential_revision,
                account_binance_uid, encryption_key_version, transaction_id,
                transaction_time, direction, currency, amount_units, amount_scale,
                counterparty_fingerprint, raw_payload_ciphertext, raw_payload_nonce,
                ingestion_status, match_status, observed_at
             ) VALUES (
                'binance-transaction-v40', 'binance-account-v40', 2,
                '100200300', 1, 'transaction-v40', '2026-08-01T00:00:10Z',
                'incoming', 'USDT', 10001, 10000, 'legacy-fingerprint-v40',
                'payload-v40', 'payload-nonce-v40', 'accepted', 'unmatched',
                '2026-08-01T00:00:20Z'
             );",
        )
        .expect("seed version 40 Binance settlement state");

        apply(&conn).expect("upgrade version 40 through Binance settlement hardening");

        let account = conn
            .query_row(
                "SELECT degraded_since, updated_at, poll_cursor_at,
                        poll_scan_cursor_at, poll_scan_target_at
                   FROM binance_payment_accounts
                  WHERE id = 'binance-account-v40'",
                [],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                    ))
                },
            )
            .expect("read migrated Binance payment account");
        assert_eq!(account.0.as_deref(), Some(account.1.as_str()));
        assert_eq!(account.2.as_deref(), Some("2026-08-01T00:00:00Z"));
        assert_eq!(account.3, None);
        assert_eq!(account.4, None);

        let transaction_identity = conn
            .query_row(
                "SELECT payer_binance_id_fingerprint, counterparty_fingerprint_source
                   FROM binance_pay_transactions
                  WHERE id = 'binance-transaction-v40'",
                [],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                    ))
                },
            )
            .expect("read migrated Binance transaction identity");
        assert_eq!(transaction_identity.0, None);
        assert_eq!(transaction_identity.1.as_deref(), Some("legacy_mixed"));

        conn.execute(
            "UPDATE binance_payment_accounts
                SET uid_confirmation_source = 'payer_history'
              WHERE id = 'binance-account-v40'",
            [],
        )
        .expect("admit outgoing payer-history UID proof");

        let unpaired_scan_cursor = conn.execute(
            "UPDATE binance_payment_accounts
                SET poll_scan_cursor_at = '2026-08-01T00:00:01Z'
              WHERE id = 'binance-account-v40'",
            [],
        );
        assert!(
            unpaired_scan_cursor.is_err(),
            "a resumable scan cursor must always carry its target watermark"
        );
    }

    #[test]
    fn migration_47_replaces_manual_binance_uids_and_rebuilds_normalized_methods() {
        let conn = memory_connection();
        install_schema_through(&conn, 46);
        conn.execute_batch(
            r#"
            INSERT INTO account_payment_profiles
                (user_id, owner_email, methods_json, contacts_json, updated_at)
            VALUES
                ('bound-profile', 'bound@example.com',
                 '[{"kind":"custom","instructions":"wire"},{"kind":"binance","account":"111111111","qrImageUrl":"https://example.com/bound.png","settlementAsset":"USDT"}]',
                 '[]', '2026-09-01T00:00:00Z'),
                ('qr-only-profile', 'qr@example.com',
                 '[{"kind":"binance","account":"333333333","qrImageUrl":"https://example.com/qr.png","settlementAsset":"USDT"}]',
                 '[]', '2026-09-01T00:00:00Z'),
                ('uid-only-profile', 'uid@example.com',
                 '[{"kind":"binance","account":"444444444","settlementAsset":"USDT"}]',
                 '[]', '2026-09-01T00:00:00Z'),
                ('missing-method-profile', 'missing@example.com',
                 '[{"kind":"custom","instructions":"cash"}]',
                 '[]', '2026-09-01T00:00:00Z');

            INSERT INTO account_payment_methods
                (id, profile_user_id, position, kind, method_json, enabled, created_at, updated_at)
            VALUES
                ('stale-bound', 'bound-profile', 0, 'binance',
                 '{"kind":"binance","account":"111111111"}', 1, 'then', 'then'),
                ('stale-qr', 'qr-only-profile', 0, 'binance',
                 '{"kind":"binance","account":"333333333"}', 1, 'then', 'then'),
                ('stale-uid', 'uid-only-profile', 0, 'binance',
                 '{"kind":"binance","account":"444444444"}', 1, 'then', 'then');

            INSERT INTO binance_payment_accounts (
                id, supplier_user_id, binance_uid, masked_api_key,
                credential_fingerprint, credentials_ciphertext, credential_nonce,
                encryption_key_version, credential_revision, status, automation_mode,
                payment_home_region, permissions_json, permissions_verified_at,
                uid_confirmed, uid_confirmation_source, created_at, updated_at
            ) VALUES
                ('bound-account', 'bound-profile', '222222222', 'key-***',
                 'fingerprint-bound', 'ciphertext-bound', 'nonce-bound', 1, 1,
                 'verified', 'enabled', 'test', '{}', '2026-09-01T00:00:00Z',
                 1, 'receiver_history', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z'),
                ('missing-method-account', 'missing-method-profile', '555555555', 'key-***',
                 'fingerprint-missing', 'ciphertext-missing', 'nonce-missing', 1, 1,
                 'disabled', 'shadow', 'test', '{}', '2026-09-01T00:00:00Z',
                 1, 'payer_history', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z');
            "#,
        )
        .expect("seed pre-migration Binance payment profiles");

        conn.execute_batch(include_str!("../schema/0047_binance_api_managed_uid.sql"))
            .expect("apply API-managed Binance UID migration");

        let read_methods = |user_id: &str| -> Vec<serde_json::Value> {
            let value: String = conn
                .query_row(
                    "SELECT methods_json FROM account_payment_profiles WHERE user_id = ?1",
                    params![user_id],
                    |row| row.get(0),
                )
                .expect("read migrated payment methods");
            serde_json::from_str(&value).expect("decode migrated payment methods")
        };

        let bound = read_methods("bound-profile");
        let bound_binance = bound
            .iter()
            .find(|method| method["kind"] == "binance")
            .expect("bound Binance method");
        assert_eq!(bound_binance["account"], "222222222");
        assert_eq!(bound_binance["qrImageUrl"], "https://example.com/bound.png");
        assert_eq!(bound_binance["settlementAsset"], "USDT");

        let qr_only = read_methods("qr-only-profile");
        assert_eq!(qr_only.len(), 1);
        assert!(qr_only[0].get("account").is_none());
        assert!(qr_only[0].get("settlementAsset").is_none());
        assert_eq!(qr_only[0]["qrImageUrl"], "https://example.com/qr.png");

        assert!(read_methods("uid-only-profile").is_empty());

        let missing = read_methods("missing-method-profile");
        assert_eq!(missing.len(), 2);
        assert_eq!(missing[1]["kind"], "binance");
        assert_eq!(missing[1]["account"], "555555555");
        assert_eq!(missing[1]["settlementAsset"], "USDT");

        for user_id in [
            "bound-profile",
            "qr-only-profile",
            "uid-only-profile",
            "missing-method-profile",
        ] {
            let normalized = conn
                .prepare(
                    "SELECT method_json FROM account_payment_methods
                     WHERE profile_user_id = ?1 ORDER BY position",
                )
                .expect("prepare normalized payment method query")
                .query_map(params![user_id], |row| row.get::<_, String>(0))
                .expect("query normalized payment methods")
                .map(|value| {
                    serde_json::from_str::<serde_json::Value>(
                        &value.expect("read normalized payment method"),
                    )
                    .expect("decode normalized payment method")
                })
                .collect::<Vec<_>>();
            assert_eq!(normalized, read_methods(user_id), "user_id={user_id}");
        }
    }

    #[test]
    fn migration_48_keeps_only_api_key_managed_binance_methods() {
        let conn = memory_connection();
        install_schema_through(&conn, 47);
        conn.execute_batch(
            r#"
            INSERT INTO account_payment_profiles
                (user_id, owner_email, methods_json, contacts_json, updated_at)
            VALUES
                ('bound-profile', 'bound@example.com',
                 '[{"kind":"binance","account":"111111111","qrImageUrl":"https://example.com/old.png","assetUrl":"/v1/account/payment-assets/old-binance-asset","settlementAsset":"USDT"},{"kind":"custom","instructions":"wire"},{"kind":"binance","qrImageUrl":"https://example.com/duplicate.png"}]',
                 '[]', '2026-09-01T00:00:00Z'),
                ('manual-profile', 'manual@example.com',
                 '[{"kind":"binance","qrImageUrl":"https://example.com/manual.png"}]',
                 '[]', '2026-09-01T00:00:00Z'),
                ('missing-method-profile', 'missing@example.com',
                 '[{"kind":"custom","instructions":"cash"}]',
                 '[]', '2026-09-01T00:00:00Z');

            INSERT INTO account_payment_methods
                (id, profile_user_id, position, kind, method_json, enabled, created_at, updated_at)
            VALUES
                ('stale-bound', 'bound-profile', 0, 'binance',
                 '{"kind":"binance","qrImageUrl":"https://example.com/old.png"}', 1, 'then', 'then'),
                ('stale-manual', 'manual-profile', 0, 'binance',
                 '{"kind":"binance","qrImageUrl":"https://example.com/manual.png"}', 1, 'then', 'then');

            INSERT INTO account_payment_assets
                (id, user_id, source_url, media_type, content, sha256, created_at)
            VALUES
                ('old-binance-asset', 'bound-profile', 'https://example.com/old.png',
                 'image/png', X'010203', 'asset-sha', '2026-09-01T00:00:00Z');

            INSERT INTO binance_payment_accounts (
                id, supplier_user_id, binance_uid, masked_api_key,
                credential_fingerprint, credentials_ciphertext, credential_nonce,
                encryption_key_version, credential_revision, status, automation_mode,
                payment_home_region, permissions_json, permissions_verified_at,
                uid_confirmed, uid_confirmation_source, created_at, updated_at
            ) VALUES
                ('bound-account', 'bound-profile', '222222222', 'key-***',
                 'fingerprint-bound', 'ciphertext-bound', 'nonce-bound', 1, 1,
                 'verified', 'enabled', 'test', '{}', '2026-09-01T00:00:00Z',
                 1, 'receiver_history', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z'),
                ('missing-method-account', 'missing-method-profile', '555555555', 'key-***',
                 'fingerprint-missing', 'ciphertext-missing', 'nonce-missing', 1, 1,
                 'disabled', 'shadow', 'test', '{}', '2026-09-01T00:00:00Z',
                 1, 'payer_history', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z');
            "#,
        )
        .expect("seed API-key-only Binance migration fixtures");

        apply(&conn).expect("apply Binance API-key-only migration");

        let read_methods = |user_id: &str| -> Vec<serde_json::Value> {
            let value: String = conn
                .query_row(
                    "SELECT methods_json FROM account_payment_profiles WHERE user_id = ?1",
                    params![user_id],
                    |row| row.get(0),
                )
                .expect("read migrated payment methods");
            serde_json::from_str(&value).expect("decode migrated payment methods")
        };

        let bound = read_methods("bound-profile");
        assert_eq!(bound.len(), 2);
        assert_eq!(bound[0]["kind"], "custom");
        assert_eq!(
            bound[1],
            serde_json::json!({
                "kind": "binance",
                "account": "222222222",
                "settlementAsset": "USDT"
            })
        );
        assert!(read_methods("manual-profile").is_empty());
        assert_eq!(
            read_methods("missing-method-profile")[1],
            serde_json::json!({
                "kind": "binance",
                "account": "555555555",
                "settlementAsset": "USDT"
            })
        );

        for user_id in ["bound-profile", "manual-profile", "missing-method-profile"] {
            let normalized = conn
                .prepare(
                    "SELECT method_json FROM account_payment_methods
                     WHERE profile_user_id = ?1 ORDER BY position",
                )
                .expect("prepare normalized payment method query")
                .query_map(params![user_id], |row| row.get::<_, String>(0))
                .expect("query normalized payment methods")
                .map(|value| {
                    serde_json::from_str::<serde_json::Value>(
                        &value.expect("read normalized payment method"),
                    )
                    .expect("decode normalized payment method")
                })
                .collect::<Vec<_>>();
            assert_eq!(normalized, read_methods(user_id), "user_id={user_id}");
        }

        let retained_asset_count = conn
            .query_row(
                "SELECT COUNT(*) FROM account_payment_assets WHERE id = 'old-binance-asset'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count retained cached payment assets");
        assert_eq!(retained_asset_count, 1);
    }

    #[test]
    fn migration_49_adds_prepaid_funding_without_reinterpreting_historical_debt() {
        let conn = memory_connection();
        install_schema_through(&conn, 48);
        conn.execute_batch(
            r#"
            INSERT INTO market_credit_accounts (
                id, buyer_user_id, buyer_email, supplier_user_id, supplier_email,
                currency, status, balance_units, open_invoice_id, credit_kind,
                credit_limit_minor, credit_source, credit_revision, version,
                created_at, updated_at
            ) VALUES (
                'migration-49-account', 'migration-49-buyer', 'buyer@example.com',
                'migration-49-supplier', 'supplier@example.com', 'USD',
                'settlement_due', 123456, 'migration-49-invoice', 'limited',
                5000, 'counterparty', 7, 9,
                '2026-09-01T00:00:00Z', '2026-09-02T00:00:00Z'
            );
            INSERT INTO market_invoices (
                id, account_id, sequence, amount_minor, amount_cny_minor,
                usd_cny_rate_micros, amount_units, currency, payment_methods_json,
                payment_contacts_json, payment_profile_updated_at, status,
                due_at, deadline_at, opened_at
            ) VALUES (
                'migration-49-invoice', 'migration-49-account', 3, 2, 14,
                7000000, 123456, 'USD', '[]', '[]',
                '2026-09-01T00:00:00Z', 'open',
                '2026-09-03T00:00:00Z', '2026-09-04T00:00:00Z',
                '2026-09-02T00:00:00Z'
            );
            INSERT INTO market_external_payment_receipts (
                id, invoice_id, payment_intent_id, payment_account_id,
                transaction_id, source, matched_by, asset,
                expected_amount_units, actual_amount_units, confirmed_at
            ) VALUES (
                'migration-49-receipt', 'historical-paid-invoice',
                'historical-payment-intent', 'historical-payment-account',
                'historical-transaction', 'binance_auto', 'exact_amount', 'USDT',
                100037, 100037, '2026-08-01T00:00:00Z'
            );
            INSERT INTO market_public_credit_policies (
                supplier_user_id, supplier_email, currency, enabled, limit_minor,
                revision, risk_acknowledged_at, created_at, updated_at
            ) VALUES (
                'migration-49-supplier', 'supplier@example.com', 'USD', 1, 5000,
                4, '2026-08-01T00:00:00Z', '2026-08-01T00:00:00Z',
                '2026-08-01T00:00:00Z'
            );
            "#,
        )
        .expect("seed version 48 billing history");
        let account_before: (
            String,
            i64,
            Option<String>,
            String,
            Option<i64>,
            String,
            i64,
            i64,
        ) = conn
            .query_row(
                "SELECT status, balance_units, open_invoice_id, credit_kind,
                        credit_limit_minor, credit_source, credit_revision, version
                 FROM market_credit_accounts WHERE id = 'migration-49-account'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                        row.get(7)?,
                    ))
                },
            )
            .expect("snapshot historical credit account");
        let invoice_before: (i64, i64, i64, String) = conn
            .query_row(
                "SELECT amount_minor, amount_units, sequence, status
                 FROM market_invoices WHERE id = 'migration-49-invoice'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .expect("snapshot historical invoice");
        let receipt_before: (String, String, i64, i64, String) = conn
            .query_row(
                "SELECT payment_account_id, transaction_id, expected_amount_units,
                        actual_amount_units, confirmed_at
                 FROM market_external_payment_receipts WHERE id = 'migration-49-receipt'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .expect("snapshot historical receipt");

        apply(&conn).expect("apply prepaid funding migration");

        let account_after = conn
            .query_row(
                "SELECT status, balance_units, open_invoice_id, credit_kind,
                        credit_limit_minor, credit_source, credit_revision, version
                 FROM market_credit_accounts WHERE id = 'migration-49-account'",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, Option<i64>>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, i64>(6)?,
                        row.get::<_, i64>(7)?,
                    ))
                },
            )
            .expect("read migrated credit account");
        let invoice_after = conn
            .query_row(
                "SELECT amount_minor, amount_units, sequence, status
                 FROM market_invoices WHERE id = 'migration-49-invoice'",
                [],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                },
            )
            .expect("read migrated invoice");
        let receipt_after = conn
            .query_row(
                "SELECT payment_account_id, transaction_id, expected_amount_units,
                        actual_amount_units, confirmed_at
                 FROM market_external_payment_receipts WHERE id = 'migration-49-receipt'",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, String>(4)?,
                    ))
                },
            )
            .expect("read migrated receipt");
        assert_eq!(account_after, account_before);
        assert_eq!(invoice_after, invoice_before);
        assert_eq!(receipt_after, receipt_before);
        let prepaid_tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (
                    'market_prepaid_accounts', 'market_prepaid_ledger_entries',
                    'market_funding_intents', 'market_funding_amount_reservations',
                    'market_funding_receipts', 'market_funding_reservations',
                    'market_accrual_allocations', 'market_prepaid_refund_requests',
                    'market_prepaid_adjustment_credits'
                 )",
                [],
                |row| row.get(0),
            )
            .expect("count prepaid funding tables");
        assert_eq!(prepaid_tables, 9);
        let legacy_only: i64 = conn
            .query_row(
                "SELECT legacy_only FROM market_public_credit_policies
                 WHERE supplier_user_id = 'migration-49-supplier'",
                [],
                |row| row.get(0),
            )
            .expect("read migrated public credit fence");
        assert_eq!(legacy_only, 1);
    }

    #[test]
    fn migration_50_adds_a_safe_default_funding_runway_alert_state() {
        let conn = memory_connection();
        install_schema_through(&conn, 49);
        conn.execute_batch(
            r#"
            INSERT INTO market_credit_accounts (
                id, buyer_user_id, buyer_email, supplier_user_id, supplier_email,
                currency, status, balance_units, credit_kind, credit_source,
                credit_revision, created_at, updated_at
            ) VALUES (
                'migration-50-account', 'migration-50-buyer', 'buyer@example.com',
                'migration-50-supplier', 'supplier@example.com', 'USD', 'active',
                0, 'none', 'counterparty', 1, '2026-09-20T00:00:00Z',
                '2026-09-20T00:00:00Z'
            );
            "#,
        )
        .expect("seed version 49 credit account");

        apply(&conn).expect("apply funding runway alert migration");
        let level: String = conn
            .query_row(
                "SELECT funding_runway_alert_level FROM market_credit_accounts
                 WHERE id = 'migration-50-account'",
                [],
                |row| row.get(0),
            )
            .expect("read migrated runway alert level");
        assert_eq!(level, "none");
        assert!(
            conn.execute(
                "UPDATE market_credit_accounts
                 SET funding_runway_alert_level = 'invalid'
                 WHERE id = 'migration-50-account'",
                [],
            )
            .is_err()
        );
    }

    #[test]
    fn migration_51_preserves_legacy_share_quotes_and_tolerates_bad_snapshots() {
        let conn = memory_connection();
        install_schema_through(&conn, 50);
        conn.execute_batch(
            r#"
            INSERT INTO share_market_listings (
                id, share_id, installation_id, owner_user_id, owner_email,
                status, created_at, updated_at
            ) VALUES (
                'migration-51-listing', 'migration-51-share', 'migration-51-installation',
                'migration-51-owner', 'owner@example.com', 'active',
                '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'
            );
            INSERT INTO share_market_seats (
                id, listing_id, position, status, token_period_json,
                daily_rate_minor, currency, offer_revision, created_at, updated_at
            ) VALUES
                ('migration-51-paid-seat', 'migration-51-listing', 1, 'available',
                 '"day"', 1200, 'USD', 1, '2026-09-20T00:00:00Z',
                 '2026-09-20T00:00:00Z'),
                ('migration-51-bad-seat', 'migration-51-listing', 2, 'available',
                 '"day"', NULL, NULL, 1, '2026-09-20T00:00:00Z',
                 '2026-09-20T00:00:00Z');
            INSERT INTO share_market_rent_quotes (
                id, seat_id, listing_id, share_id, renter_user_id, renter_email,
                offer_revision, snapshot_json, trial_seconds_remaining, status,
                expires_at, created_at, updated_at
            ) VALUES
                ('migration-51-paid-quote', 'migration-51-paid-seat',
                 'migration-51-listing', 'migration-51-share', 'migration-51-renter',
                 'renter@example.com', 1, '{"dailyRateMinor":1200}', 0, 'active',
                 '2026-09-20T00:02:00Z', '2026-09-20T00:00:00Z',
                 '2026-09-20T00:00:00Z'),
                ('migration-51-bad-quote', 'migration-51-bad-seat',
                 'migration-51-listing', 'migration-51-share', 'migration-51-renter-bad',
                 'bad@example.com', 1, 'not-json', 0, 'active',
                 '2026-09-20T00:02:00Z', '2026-09-20T00:00:00Z',
                 '2026-09-20T00:00:00Z');
            "#,
        )
        .expect("seed version 50 Share quotes");

        apply(&conn).expect("apply recurring billing migration");
        let paid: (String, String) = conn
            .query_row(
                "SELECT pricing_model, json_extract(snapshot_json, '$.pricingModel')
                 FROM share_market_rent_quotes WHERE id = 'migration-51-paid-quote'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read migrated legacy paid quote");
        assert_eq!(
            paid,
            ("legacy_metered_daily".into(), "legacy_metered_daily".into())
        );
        let malformed: (String, String) = conn
            .query_row(
                "SELECT pricing_model, snapshot_json FROM share_market_rent_quotes
                 WHERE id = 'migration-51-bad-quote'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read migrated malformed quote");
        assert_eq!(malformed, ("free".into(), "not-json".into()));
    }

    #[test]
    fn migration_30_installs_user_model_routing_without_a_share_foreign_key() {
        let conn = memory_connection();
        install_schema_through(&conn, 29);
        conn.execute_batch(
            "INSERT INTO users (id, email_normalized, created_at, last_login_at)
             VALUES ('route-user', 'route@example.com', 'now', 'now');",
        )
        .expect("seed routing user before upgrade");

        apply(&conn).expect("upgrade version 29 through user model routing schema");

        let table_count = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name IN (
                    'user_model_routing_profiles',
                    'user_model_routes',
                    'user_model_route_events'
                 )",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count user model routing tables");
        assert_eq!(table_count, 3);

        let route_foreign_keys = conn
            .prepare("PRAGMA foreign_key_list('user_model_routes')")
            .expect("prepare route foreign keys")
            .query_map([], |row| row.get::<_, String>(2))
            .expect("query route foreign keys")
            .collect::<Result<Vec<_>, _>>()
            .expect("read route foreign keys");
        assert_eq!(route_foreign_keys, vec!["users".to_string()]);

        conn.execute_batch(
            "INSERT INTO user_model_routing_profiles
                (user_id, revision, created_at, updated_at)
             VALUES ('route-user', 1, 'now', 'now');
             INSERT INTO user_model_routes
                (id, user_id, app_type, requested_model, target_share_id, created_at, updated_at)
             VALUES ('route-stale', 'route-user', 'codex', 'gpt-exact',
                     'removed-share', 'now', 'now');",
        )
        .expect("stale Share target remains representable");
        let duplicate = conn.execute(
            "INSERT INTO user_model_routes
                (id, user_id, app_type, requested_model, target_share_id, created_at, updated_at)
             VALUES ('route-duplicate', 'route-user', 'codex', 'gpt-exact',
                     'another-share', 'now', 'now')",
            [],
        );
        assert!(duplicate.is_err(), "exact route keys must remain unique");

        let latest_version = conn
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get::<_, i64>(0)
            })
            .expect("read upgraded schema version");
        assert_eq!(
            latest_version,
            MIGRATIONS.last().expect("latest migration").0
        );
    }

    #[test]
    fn migration_35_installs_share_scoped_client_bans() {
        let conn = memory_connection();
        install_schema_through(&conn, 34);

        apply(&conn).expect("upgrade to Share client bans");

        let table_count = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                  WHERE type = 'table' AND name = 'share_client_bans'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("inspect Share client ban table");
        assert_eq!(table_count, 1);
        let latest_version = conn
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get::<_, i64>(0)
            })
            .expect("read upgraded schema version");
        assert_eq!(
            latest_version,
            MIGRATIONS.last().expect("latest migration").0
        );
    }

    #[test]
    fn migration_31_preserves_exact_routes_and_admits_only_the_standalone_wildcard() {
        let conn = memory_connection();
        install_schema_through(&conn, 30);
        conn.execute_batch(
            "INSERT INTO users (id, email_normalized, created_at, last_login_at)
             VALUES ('wildcard-user', 'wildcard@example.com', 'now', 'now');
             INSERT INTO user_model_routes
                (id, user_id, app_type, requested_model, target_share_id, created_at, updated_at)
             VALUES ('route-kept', 'wildcard-user', 'codex', 'gpt-5.6-sol',
                     'share-a', 'then', 'then');",
        )
        .expect("seed an exact route before the wildcard upgrade");

        apply(&conn).expect("upgrade version 30 through the wildcard schema");

        // The table is rebuilt to add the CHECK; existing rows must survive intact,
        // identity and timestamps included, or saved routes would silently vanish.
        let kept = conn
            .query_row(
                "SELECT requested_model, target_share_id, created_at
                 FROM user_model_routes WHERE id = 'route-kept'",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .expect("exact route survives the rebuild");
        assert_eq!(
            kept,
            (
                "gpt-5.6-sol".to_string(),
                "share-a".to_string(),
                "then".to_string()
            )
        );

        let route_foreign_keys = conn
            .prepare("PRAGMA foreign_key_list('user_model_routes')")
            .expect("prepare route foreign keys")
            .query_map([], |row| row.get::<_, String>(2))
            .expect("query route foreign keys")
            .collect::<Result<Vec<_>, _>>()
            .expect("read route foreign keys");
        assert_eq!(route_foreign_keys, vec!["users".to_string()]);

        conn.execute_batch(
            "INSERT INTO user_model_routes
                (id, user_id, app_type, requested_model, target_share_id, created_at, updated_at)
             VALUES ('route-wildcard', 'wildcard-user', 'codex', '*',
                     'share-c', 'now', 'now');",
        )
        .expect("the standalone wildcard is a valid route key");

        let second_wildcard = conn.execute(
            "INSERT INTO user_model_routes
                (id, user_id, app_type, requested_model, target_share_id, created_at, updated_at)
             VALUES ('route-wildcard-2', 'wildcard-user', 'codex', '*',
                     'share-d', 'now', 'now')",
            [],
        );
        assert!(
            second_wildcard.is_err(),
            "the existing unique key must cap each (user, app) at one wildcard"
        );

        conn.execute_batch(
            "INSERT INTO user_model_routes
                (id, user_id, app_type, requested_model, target_share_id, created_at, updated_at)
             VALUES ('route-wildcard-claude', 'wildcard-user', 'claude', '*',
                     'share-e', 'now', 'now');",
        )
        .expect("wildcards are scoped per app, not per user");

        for pattern in ["gpt-*", "*-turbo", "a*b"] {
            let partial = conn.execute(
                "INSERT INTO user_model_routes
                    (id, user_id, app_type, requested_model, target_share_id, created_at, updated_at)
                 VALUES ('route-pattern', 'wildcard-user', 'gemini', ?1,
                         'share-f', 'now', 'now')",
                params![pattern],
            );
            assert!(
                partial.is_err(),
                "`{pattern}` must be rejected so `*` cannot decay into pattern matching"
            );
        }
    }

    #[test]
    fn migration_32_adds_fail_closed_grok_policy_and_typed_media_log_columns() {
        let conn = memory_connection();
        install_schema_through(&conn, 31);

        apply(&conn).expect("upgrade version 31 through Grok media schema");

        let share_columns = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('shares')
                 WHERE name IN (
                    'grok_image_generation_enabled',
                    'grok_image_edit_enabled',
                    'grok_video_generation_enabled'
                 ) AND [notnull] = 1 AND dflt_value = '0'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count fail-closed Grok Share policy columns");
        assert_eq!(share_columns, 3);

        let request_log_columns = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('share_request_logs')
                 WHERE name IN (
                    'request_kind', 'operation', 'parent_request_id', 'error_message',
                    'media_task_id', 'media_status', 'video_duration_seconds',
                    'video_resolution', 'video_aspect_ratio'
                 )",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count typed media request log columns");
        assert_eq!(request_log_columns, 9);

        let media_indexes = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'index' AND name IN (
                    'idx_share_request_logs_share_kind_created',
                    'idx_share_request_logs_parent_request',
                    'idx_share_request_logs_media_task'
                 )",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("count media request log indexes");
        assert_eq!(media_indexes, 3);
    }

    #[test]
    fn migration_33_adds_truthful_request_usage_semantics() {
        let conn = memory_connection();
        install_schema_through(&conn, 32);
        conn.execute_batch(
            "INSERT INTO share_request_logs (
                request_id, installation_id, share_id, share_name, provider_id,
                provider_name, app_type, model, request_model, status_code,
                latency_ms, input_tokens, output_tokens, cache_read_tokens,
                cache_creation_tokens, is_streaming, created_at
             ) VALUES (
                'legacy-request', 'installation', 'share', 'Share', 'provider',
                'Provider', 'codex', 'gpt-test', 'gpt-test', 200,
                1000, 10, 2, 0, 0, 1, 1
             );",
        )
        .expect("seed version 32 request log");

        apply(&conn).expect("upgrade request usage semantics");

        let legacy = conn
            .query_row(
                "SELECT cache_usage_observed, usage_estimated
                   FROM share_request_logs WHERE request_id = 'legacy-request'",
                [],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
            )
            .expect("read migrated request usage semantics");
        assert_eq!(legacy, (1, 0));
        let latest_version = conn
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get::<_, i64>(0)
            })
            .expect("read upgraded schema version");
        assert_eq!(
            latest_version,
            MIGRATIONS.last().expect("latest migration").0
        );
    }

    #[test]
    fn migration_34_backfills_paid_seat_trial_hours() {
        let conn = memory_connection();
        install_schema_through(&conn, 33);
        conn.execute_batch(
            "INSERT INTO share_market_listings
                (id, share_id, installation_id, owner_user_id, owner_email, status,
                 created_at, updated_at)
             VALUES ('listing-trial', 'share-trial', 'installation-trial', 'owner',
                     'owner@example.com', 'active', 'now', 'now');
             INSERT INTO share_market_seats
                (id, listing_id, position, status, token_period_json, daily_rate_minor,
                 currency, offer_revision, created_at, updated_at)
             VALUES
                ('seat-paid', 'listing-trial', 1, 'available', '\"day\"', 1200, 'USD', 1,
                 'now', 'now'),
                ('seat-free', 'listing-trial', 2, 'available', '\"day\"', NULL, NULL, 1,
                 'now', 'now');
             INSERT INTO share_market_subscriptions
                (id, seat_id, listing_id, share_id, installation_id, entitlement_id,
                 owner_user_id, owner_email, renter_user_id, renter_email, status,
                 token_period_json, daily_rate_minor, currency, offer_revision,
                 created_at, updated_at)
             VALUES
                ('sub-paid', 'seat-paid', 'listing-trial', 'share-trial',
                 'installation-trial', 'entitlement-paid', 'owner', 'owner@example.com',
                 'renter', 'renter@example.com', 'released', '\"day\"', 1200, 'USD', 1,
                 'now', 'now'),
                ('sub-free', 'seat-free', 'listing-trial', 'share-trial',
                 'installation-trial', 'entitlement-free', 'owner', 'owner@example.com',
                 'renter-free', 'free@example.com', 'released', '\"day\"', NULL, NULL, 1,
                 'now', 'now');",
        )
        .expect("seed paid and free Share seats before trial migration");

        apply(&conn).expect("upgrade to seat trial columns");

        let paid_hours: Option<i64> = conn
            .query_row(
                "SELECT trial_hours FROM share_market_seats WHERE id = 'seat-paid'",
                [],
                |row| row.get(0),
            )
            .expect("read paid seat trial hours");
        let free_hours: Option<i64> = conn
            .query_row(
                "SELECT trial_hours FROM share_market_seats WHERE id = 'seat-free'",
                [],
                |row| row.get(0),
            )
            .expect("read free seat trial hours");
        let paid_sub_hours: Option<i64> = conn
            .query_row(
                "SELECT trial_hours FROM share_market_subscriptions WHERE id = 'sub-paid'",
                [],
                |row| row.get(0),
            )
            .expect("read paid subscription trial hours");
        let free_sub_hours: Option<i64> = conn
            .query_row(
                "SELECT trial_hours FROM share_market_subscriptions WHERE id = 'sub-free'",
                [],
                |row| row.get(0),
            )
            .expect("read free subscription trial hours");
        assert_eq!(paid_hours, Some(12));
        assert_eq!(free_hours, None);
        assert_eq!(paid_sub_hours, Some(12));
        assert_eq!(free_sub_hours, None);
    }

    #[test]
    fn migration_24_preserves_dispatched_terms_and_expires_legacy_quotes() {
        let conn = memory_connection();
        install_schema_through(&conn, 23);
        conn.execute_batch(
            "INSERT INTO shares
                (share_id, capacity_pool_id, installation_id, share_name, owner_email,
                 for_sale, app_type, token_limit, parallel_limit, tokens_used,
                 requests_count, share_status, created_at, expires_at, updated_at)
             VALUES ('share-v23', 'pool-v23', 'installation-v23', 'Share v23',
                     'owner@example.com', 'Free', 'codex', -1, -1, 0, 0, 'active',
                     '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z',
                     '2026-01-01T00:00:00Z');
             INSERT INTO share_market_listings
                (id, share_id, installation_id, owner_user_id, owner_email, status,
                 created_at, updated_at)
             VALUES ('listing-v23', 'share-v23', 'installation-v23', 'owner-v23',
                     'owner@example.com', 'active', '2026-01-01T00:00:00Z',
                     '2026-01-01T00:00:00Z');
             INSERT INTO share_market_seats
                (id, listing_id, position, status, token_period_json,
                 service_duration_days, offer_revision, current_subscription_id,
                 created_at, updated_at)
             VALUES
                ('seat-v23-pending', 'listing-v23', 1, 'reserved', '\"day\"', 7, 1,
                 'subscription-v23-pending', '2026-01-01T00:00:00Z',
                 '2026-01-01T00:00:00Z'),
                ('seat-v23-active', 'listing-v23', 2, 'occupied', '\"day\"', 7, 1,
                 'subscription-v23-active', '2026-01-01T00:00:00Z',
                 '2026-01-01T00:00:00Z');
             INSERT INTO share_market_subscriptions
                (id, seat_id, listing_id, share_id, installation_id, entitlement_id,
                 owner_user_id, owner_email, renter_user_id, renter_email, status,
                 token_period_json, service_duration_days, offer_revision,
                 activated_at, expires_at, created_at, updated_at, service_started_at)
             VALUES
                ('subscription-v23-pending', 'seat-v23-pending', 'listing-v23', 'share-v23',
                 'installation-v23', 'entitlement-v23-pending', 'owner-v23',
                 'owner@example.com', 'renter-v23-pending', 'pending@example.com',
                 'grant_pending', '\"day\"', 7, 1, NULL, NULL,
                 '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', NULL),
                ('subscription-v23-active', 'seat-v23-active', 'listing-v23', 'share-v23',
                 'installation-v23', 'entitlement-v23-active', 'owner-v23',
                 'owner@example.com', 'renter-v23-active', 'active@example.com',
                 'active_postpaid', '\"day\"', 7, 1, '2026-01-02T00:00:00Z',
                 '2026-01-09T00:00:00Z', '2026-01-01T00:00:00Z',
                 '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z');
             INSERT INTO share_market_rent_quotes
                (id, seat_id, listing_id, share_id, renter_user_id, renter_email,
                 offer_revision, snapshot_json, trial_seconds_remaining, status,
                 expires_at, created_at, updated_at)
             VALUES ('quote-v23', 'seat-v23-pending', 'listing-v23', 'share-v23',
                     'renter-v23-pending', 'pending@example.com', 1, '{}', 0, 'active',
                     '2026-01-01T00:02:00Z', '2026-01-01T00:00:00Z',
                     '2026-01-01T00:00:00Z');
             INSERT INTO market_service_contracts
                (id, account_id, product_kind, product_ref, service_ref, service_label,
                 buyer_user_id, buyer_email, supplier_user_id, supplier_email, currency,
                 daily_rate_minor, offer_revision, status, trial_seconds_remaining,
                 last_evaluated_at, activated_at, created_at, updated_at)
             VALUES ('contract-v23', 'account-v23', 'share', 'subscription-v23-active',
                     'share-v23', 'Share v23', 'renter-v23-active', 'active@example.com',
                     'owner-v23', 'owner@example.com', 'USD', 1200, 1, 'active', 0,
                     '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z',
                     '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z');",
        )
        .expect("seed version 23 Share Market contracts");

        apply(&conn).expect("upgrade version 23 Share Market contracts");

        let quote: (String, Option<String>) = conn
            .query_row(
                "SELECT status, required_app FROM share_market_rent_quotes WHERE id = 'quote-v23'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read migrated quote");
        assert_eq!(quote, ("expired".into(), None));
        let subscriptions = conn
            .prepare(
                "SELECT id, required_app, json_extract(service_snapshot_json, '$.schemaVersion'),
                        service_started_at
                 FROM share_market_subscriptions ORDER BY id",
            )
            .expect("prepare migrated subscriptions")
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })
            .expect("query migrated subscriptions")
            .collect::<Result<Vec<_>, _>>()
            .expect("read migrated subscriptions");
        assert_eq!(
            subscriptions,
            vec![
                (
                    "subscription-v23-active".into(),
                    "codex".into(),
                    0,
                    Some("2026-01-02T00:00:00Z".into()),
                ),
                ("subscription-v23-pending".into(), "codex".into(), 0, None,),
            ]
        );
        let contract_service_started_at: String = conn
            .query_row(
                "SELECT service_started_at FROM market_service_contracts
                 WHERE id = 'contract-v23'",
                [],
                |row| row.get(0),
            )
            .expect("read migrated billing service start");
        assert_eq!(contract_service_started_at, "2026-01-02T00:00:00Z");
    }

    #[test]
    fn migration_26_backfills_app_bundles_and_schedules_active_scope_upgrades() {
        let conn = memory_connection();
        install_schema_through(&conn, 25);
        conn.execute_batch(
            r#"INSERT INTO shares
                (share_id, capacity_pool_id, installation_id, share_name, owner_email,
                 for_sale, app_type, token_limit, parallel_limit, tokens_used,
                 requests_count, share_status, created_at, expires_at, updated_at)
             VALUES ('share-v25', 'pool-v25', 'installation-v25', 'Share v25',
                     'owner@example.com', 'Free', 'codex', -1, 3, 0, 0, 'active',
                     '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z',
                     '2026-01-01T00:00:00Z');
             INSERT INTO share_market_listings
                (id, share_id, installation_id, owner_user_id, owner_email, status,
                 created_at, updated_at)
             VALUES ('listing-v25', 'share-v25', 'installation-v25', 'owner-v25',
                     'owner@example.com', 'active', '2026-01-01T00:00:00Z',
                     '2026-01-01T00:00:00Z');
             INSERT INTO share_market_seats
                (id, listing_id, position, status, token_period_json, offer_revision,
                 current_subscription_id, created_at, updated_at)
             VALUES
                ('seat-v25-active', 'listing-v25', 1, 'occupied', '"day"', 1,
                 'subscription-v25-active', '2026-01-01T00:00:00Z',
                 '2026-01-01T00:00:00Z'),
                ('seat-v25-released', 'listing-v25', 2, 'available', '"day"', 1,
                 NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
             INSERT INTO share_market_subscriptions
                (id, seat_id, listing_id, share_id, installation_id, entitlement_id,
                 owner_user_id, owner_email, renter_user_id, renter_email, status,
                 token_period_json, offer_revision, activated_at, service_started_at,
                 created_at, updated_at, released_at, required_app,
                 service_snapshot_json, app_scope_enforced_at)
             VALUES
                ('subscription-v25-active', 'seat-v25-active', 'listing-v25',
                 'share-v25', 'installation-v25', 'entitlement-v25-active',
                 'owner-v25', 'owner@example.com', 'renter-v25-active',
                 'active@example.com', 'active_free', '"day"', 1,
                 '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z',
                 '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', NULL, 'codex',
                 '{"schemaVersion":1,"requiredApp":"codex","supportedApps":["claude","codex"]}',
                 '2026-01-02T00:00:00Z'),
                ('subscription-v25-released', 'seat-v25-released', 'listing-v25',
                 'share-v25', 'installation-v25', 'entitlement-v25-released',
                 'owner-v25', 'owner@example.com', 'renter-v25-released',
                 'released@example.com', 'released', '"day"', 1, NULL, NULL,
                 '2026-01-01T00:00:00Z', '2026-01-03T00:00:00Z',
                 '2026-01-03T00:00:00Z', 'gemini', '{}',
                 '2026-01-02T00:00:00Z');
             INSERT INTO share_market_rent_quotes
                (id, seat_id, listing_id, share_id, renter_user_id, renter_email,
                 offer_revision, snapshot_json, trial_seconds_remaining, status,
                 required_app, expires_at, created_at, updated_at)
             VALUES
                ('quote-v25-active', 'seat-v25-active', 'listing-v25', 'share-v25',
                 'quote-renter-v25-active', 'quote-active@example.com', 1,
                 '{"service":{"schemaVersion":1,"requiredApp":"codex","supportedApps":["claude","codex"]}}',
                 0, 'active', 'codex', '2026-01-01T00:02:00Z',
                 '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
                ('quote-v25-consumed', 'seat-v25-released', 'listing-v25', 'share-v25',
                 'quote-renter-v25-consumed', 'quote-consumed@example.com', 1, '{}',
                 0, 'consumed', 'gemini', '2026-01-01T00:02:00Z',
                 '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');"#,
        )
        .expect("seed version 25 App-scoped Share Market contracts");

        apply(&conn).expect("upgrade version 25 Share Market App contracts");

        let quotes = conn
            .prepare(
                "SELECT id, status, contract_apps_json
                 FROM share_market_rent_quotes ORDER BY id",
            )
            .expect("prepare migrated App quote rows")
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .expect("query migrated App quote rows")
            .collect::<Result<Vec<_>, _>>()
            .expect("read migrated App quote rows");
        assert_eq!(
            quotes,
            vec![
                (
                    "quote-v25-active".into(),
                    "expired".into(),
                    r#"["claude","codex"]"#.into(),
                ),
                (
                    "quote-v25-consumed".into(),
                    "consumed".into(),
                    r#"["gemini"]"#.into(),
                ),
            ]
        );
        let subscriptions = conn
            .prepare(
                "SELECT id, contract_apps_json, app_scope_enforced_at
                 FROM share_market_subscriptions ORDER BY id",
            )
            .expect("prepare migrated App subscription rows")
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .expect("query migrated App subscription rows")
            .collect::<Result<Vec<_>, _>>()
            .expect("read migrated App subscription rows");
        assert_eq!(
            subscriptions,
            vec![
                (
                    "subscription-v25-active".into(),
                    r#"["claude","codex"]"#.into(),
                    None,
                ),
                (
                    "subscription-v25-released".into(),
                    r#"["gemini"]"#.into(),
                    Some("2026-01-02T00:00:00Z".into()),
                ),
            ]
        );
        let invalid_bundle = conn.execute(
            "UPDATE share_market_subscriptions SET contract_apps_json = '{}' WHERE id = ?1",
            params!["subscription-v25-active"],
        );
        assert!(
            invalid_bundle.is_err(),
            "contract Apps must remain a JSON array"
        );
    }

    #[test]
    fn migration_25_matches_runtime_public_market_projection_and_backfills_release_time() {
        let conn = memory_connection();
        install_schema_through(&conn, 24);
        let payload = serde_json::json!({
            "summary": "Share seat rented",
            "marketKind": "share",
            "billingEventType": "service_started",
            "installationId": "installation-v24",
            "shareId": "share-v24",
            "shareName": "Share v24",
            "appType": "codex",
            "subdomain": "share-v24-route",
            "ownerEmail": "owner@example.com",
            "supplierEmail": "supplier@example.com",
            "listingId": "listing-v24",
            "seatId": "seat-v24",
            "seatPosition": 1,
            "seatStatus": "occupied",
            "subscriptionStatus": "released",
            "parallelLimit": 2,
            "tokenLimit": 1_000_000,
            "tokenPeriod": "day",
            "dailyRateMinor": 1200,
            "currency": "USD",
            "serviceDurationDays": 10,
            "offerRevision": 3,
            "paymentMethods": [{
                "kind": "alipay",
                "account": "private-payment-account"
            }],
            "paymentContacts": [{
                "kind": "email",
                "value": "payments@example.com"
            }],
            "renterUserId": "private-renter-id",
            "renterEmail": "private-renter@example.com",
            "buyerEmail": "private-buyer@example.com",
            "balanceMinor": 1234,
            "invoiceId": "private-invoice",
            "paymentReference": "private-reference",
            "evidenceUrl": "https://private.invalid/evidence",
            "dispute": { "reason": "private-dispute" },
            "actorUserId": "private-actor-id",
            "actorEmail": "private-actor@example.com"
        });
        let payload_json = serde_json::to_string(&payload).expect("encode historical payload");
        let billing_payload = serde_json::json!({
            "summary": "Payment is due",
            "marketKind": "billing",
            "billingEventType": "payment_due",
            "installationId": "installation-v24",
            "supplierEmail": "supplier@example.com",
            "paymentMethods": [{
                "kind": "alipay",
                "account": "private-billing-account"
            }],
            "paymentContacts": [{
                "kind": "email",
                "value": "payments@example.com"
            }],
            "buyerUserId": "private-buyer-id",
            "buyerEmail": "private-buyer@example.com",
            "balanceMinor": 1234,
            "creditLimitMinor": 5000,
            "invoiceId": "private-invoice",
            "paymentReference": "private-reference",
            "evidenceUrl": "https://private.invalid/evidence",
            "dispute": { "reason": "private-dispute" },
            "refundReference": "private-refund-reference"
        });
        let billing_payload_json =
            serde_json::to_string(&billing_payload).expect("encode historical billing payload");
        let client_payload = serde_json::json!({
            "summary": "Client provisioned",
            "marketKind": "client",
            "installationId": "installation-v24",
            "clientLabel": "client-v24-route",
            "providerEmail": "provider@example.com",
            "hostname": "host-v24.example.com",
            "status": "active",
            "dailyRateMinor": 2400,
            "currency": "USD",
            "offerRevision": 4,
            "trialHours": 12,
            "freeDurationDays": 3,
            "activatedAt": "2026-01-01T00:00:00Z",
            "expiresAt": "2026-02-01T00:00:00Z",
            "providerDeniedClientAccess": false,
            "reason": "service ready",
            "failureCode": "none",
            "paymentMethods": [{
                "kind": "crypto",
                "account": "private-client-payment-account",
                "address": "private-client-payment-address"
            }],
            "paymentContacts": [{
                "channel": "telegram",
                "handle": "public-provider-contact"
            }],
            "clientUserId": "private-client-user-id",
            "clientOwnerEmail": "private-client-owner@example.com",
            "providerUserId": "private-provider-user-id",
            "actorUserId": "private-actor-id",
            "actorEmail": "private-actor@example.com"
        });
        let client_payload_json =
            serde_json::to_string(&client_payload).expect("encode historical Client payload");
        conn.execute_batch(
            "INSERT INTO shares
                (share_id, capacity_pool_id, installation_id, share_name, owner_email,
                 for_sale, app_type, token_limit, parallel_limit, tokens_used,
                 requests_count, share_status, created_at, expires_at, updated_at)
             VALUES ('share-v24', 'pool-v24', 'installation-v24', 'Share v24',
                     'owner@example.com', 'Free', 'codex', -1, 3, 0, 0, 'active',
                     '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z',
                     '2026-02-01T00:00:00Z');
             INSERT INTO share_market_listings
                (id, share_id, installation_id, owner_user_id, owner_email, status,
                 created_at, updated_at)
             VALUES ('listing-v24', 'share-v24', 'installation-v24', 'owner-v24',
                     'owner@example.com', 'active', '2026-01-01T00:00:00Z',
                     '2026-02-01T00:00:00Z');
             INSERT INTO share_market_seats
                (id, listing_id, position, status, token_period_json,
                 offer_revision, current_subscription_id, created_at, updated_at)
             VALUES ('seat-v24', 'listing-v24', 1, 'available', '\"day\"', 3,
                     NULL, '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z');
             INSERT INTO share_market_subscriptions
                (id, seat_id, listing_id, share_id, installation_id, entitlement_id,
                 owner_user_id, owner_email, renter_user_id, renter_email, status,
                 parallel_limit, token_limit, token_period_json, daily_rate_minor,
                 currency, service_duration_days, offer_revision, created_at, updated_at,
                 released_at)
             VALUES ('subscription-v24', 'seat-v24', 'listing-v24', 'share-v24',
                     'installation-v24', 'entitlement-v24', 'owner-v24',
                     'owner@example.com', 'renter-v24', 'renter@example.com', 'released',
                     2, 1000000, '\"day\"', 1200, 'USD', 10, 3,
                     '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z', NULL);
             INSERT INTO chat_rooms
                (id, installation_id, client_label_snapshot, owner_email_snapshot,
                 created_at, updated_at)
             VALUES ('room-v24', 'installation-v24', 'Client v24', 'owner@example.com',
                     '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');",
        )
        .expect("seed version 24 Share and chat rows");
        conn.execute(
            "INSERT INTO chat_messages (
                id, room_id, author_user_id, author_email, author_label,
                client_message_id, author_kind, message_kind, event_type,
                event_payload_json, payload_version, source_event_id, body,
                created_at, updated_at
             ) VALUES ('message-v24', 'room-v24', 'system', '', 'System message',
                       'share-market:event-v24', 'system', 'market_event', 'seat_rented',
                       ?1, 1, 'share-market:event-v24', 'Share seat rented',
                       '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            params![payload_json],
        )
        .expect("seed historical materialized market event");
        conn.execute(
            "INSERT INTO chat_messages (
                id, room_id, author_user_id, author_email, author_label,
                client_message_id, author_kind, message_kind, event_type,
                event_payload_json, payload_version, source_event_id, body,
                created_at, updated_at
             ) VALUES ('billing-message-v24', 'room-v24', 'system', '', 'System message',
                       'market_billing:event-v24', 'system', 'market_event', 'payment_due',
                       ?1, 1, 'market_billing:event-v24', 'Payment is due',
                       '2026-01-01T00:00:01Z', '2026-01-01T00:00:01Z')",
            params![billing_payload_json],
        )
        .expect("seed historical materialized billing event");
        conn.execute(
            "INSERT INTO client_chat_system_outbox (
                id, installation_id, source_kind, source_event_id, event_type,
                payload_json, follower_user_ids_json, status, attempts,
                created_at, updated_at
             ) VALUES ('outbox-v24', 'installation-v24', 'share_market', 'event-v24',
                       'seat_rented', ?1, '[]', 'dead_letter', 3,
                       '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            params![payload_json],
        )
        .expect("seed historical dead-letter market event");
        conn.execute(
            "INSERT INTO chat_messages (
                id, room_id, author_user_id, author_email, author_label,
                client_message_id, author_kind, message_kind, event_type,
                event_payload_json, payload_version, source_event_id, body,
                created_at, updated_at
             ) VALUES ('client-message-v24', 'room-v24', 'system', '', 'System message',
                       'client_market:event-v24', 'system', 'market_event', 'client_provisioned',
                       ?1, 1, 'client_market:event-v24', 'Client provisioned',
                       '2026-01-01T00:00:02Z', '2026-01-01T00:00:02Z')",
            params![client_payload_json],
        )
        .expect("seed historical materialized Client Market event");
        conn.execute(
            "INSERT INTO client_chat_system_outbox (
                id, installation_id, source_kind, source_event_id, event_type,
                payload_json, follower_user_ids_json, status, attempts,
                created_at, updated_at, completed_at
             ) VALUES ('client-outbox-v24', 'installation-v24', 'client_market',
                       'client-event-v24', 'client_provisioned', ?1, '[]', 'completed', 1,
                       '2026-01-01T00:00:02Z', '2026-01-01T00:00:02Z',
                       '2026-01-01T00:00:02Z')",
            params![client_payload_json],
        )
        .expect("seed historical completed Client Market event");

        apply(&conn).expect("upgrade version 24 public market events");

        let expected = crate::store::client_chat::public_market_event_payload(&payload);
        let (message_payload, payload_version): (String, i64) = conn
            .query_row(
                "SELECT event_payload_json, payload_version FROM chat_messages
                 WHERE id = 'message-v24'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read migrated market message");
        let outbox_payload: String = conn
            .query_row(
                "SELECT payload_json FROM client_chat_system_outbox WHERE id = 'outbox-v24'",
                [],
                |row| row.get(0),
            )
            .expect("read migrated market outbox");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&message_payload)
                .expect("decode migrated message payload"),
            expected
        );
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&outbox_payload)
                .expect("decode migrated outbox payload"),
            expected
        );
        assert_eq!(payload_version, 2);
        let (billing_message_payload, billing_payload_version): (String, i64) = conn
            .query_row(
                "SELECT event_payload_json, payload_version FROM chat_messages
                 WHERE id = 'billing-message-v24'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read migrated billing message");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&billing_message_payload)
                .expect("decode migrated billing payload"),
            crate::store::client_chat::public_market_event_payload(&billing_payload)
        );
        assert_eq!(billing_payload_version, 2);
        let expected_client =
            crate::store::client_chat::public_market_event_payload(&client_payload);
        let (client_message_payload, client_payload_version): (String, i64) = conn
            .query_row(
                "SELECT event_payload_json, payload_version FROM chat_messages
                 WHERE id = 'client-message-v24'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read migrated Client Market message");
        let client_outbox_payload: String = conn
            .query_row(
                "SELECT payload_json FROM client_chat_system_outbox
                 WHERE id = 'client-outbox-v24'",
                [],
                |row| row.get(0),
            )
            .expect("read migrated Client Market outbox");
        let client_message_payload =
            serde_json::from_str::<serde_json::Value>(&client_message_payload)
                .expect("decode migrated Client Market message");
        assert_eq!(client_message_payload, expected_client);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&client_outbox_payload)
                .expect("decode migrated Client Market outbox"),
            expected_client
        );
        assert_eq!(client_payload_version, 2);
        assert_eq!(
            client_message_payload["supplierEmail"],
            "provider@example.com"
        );
        assert_eq!(client_message_payload["clientLabel"], "client-v24-route");
        assert_eq!(client_message_payload["dailyRateMinor"], 2400);
        assert_eq!(
            client_message_payload["paymentMethodKinds"],
            serde_json::json!(["crypto"])
        );
        assert_eq!(
            client_message_payload["contacts"][0]["handle"],
            "public-provider-contact"
        );
        for private_field in [
            "clientUserId",
            "clientOwnerEmail",
            "providerUserId",
            "actorUserId",
            "actorEmail",
            "paymentMethods",
        ] {
            assert!(client_message_payload.get(private_field).is_none());
        }
        let released_at: String = conn
            .query_row(
                "SELECT released_at FROM share_market_subscriptions
                 WHERE id = 'subscription-v24'",
                [],
                |row| row.get(0),
            )
            .expect("read backfilled terminal timestamp");
        assert_eq!(released_at, "2026-02-01T00:00:00Z");
    }

    #[test]
    fn migration_25_backfills_historical_invoice_credits_into_accrual_net_amounts() {
        let conn = memory_connection();
        install_schema_through(&conn, 24);
        conn.execute_batch(
            "INSERT INTO market_credit_accounts (
                id, buyer_user_id, buyer_email, supplier_user_id, supplier_email,
                currency, status, credit_kind, credit_limit_minor, credit_source,
                credit_revision, created_at, updated_at
             ) VALUES ('credit-backfill-account', 'credit-backfill-buyer', 'buyer@example.com',
                       'credit-backfill-supplier', 'supplier@example.com', 'USD', 'active',
                       'limited', 1000, 'counterparty', 1,
                       '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
             INSERT INTO market_service_contracts (
                id, account_id, product_kind, product_ref, service_ref, service_label,
                buyer_user_id, buyer_email, supplier_user_id, supplier_email, currency,
                daily_rate_minor, offer_revision, status, trial_seconds_remaining,
                last_evaluated_at, activated_at, created_at, updated_at
             ) VALUES ('credit-backfill-contract', 'credit-backfill-account', 'client_host',
                       'credit-backfill-product', 'credit-backfill-service', 'Backfill service',
                       'credit-backfill-buyer', 'buyer@example.com', 'credit-backfill-supplier',
                       'supplier@example.com', 'USD', 100, 1, 'active', 0,
                       '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z',
                       '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
             INSERT INTO market_invoices (
                id, account_id, sequence, amount_minor, amount_cny_minor,
                usd_cny_rate_micros, amount_units, currency, payment_methods_json,
                payment_contacts_json, payment_profile_updated_at, status, due_at,
                deadline_at, opened_at
             ) VALUES ('credit-backfill-invoice', 'credit-backfill-account', 1, 1, 7,
                       7000000, 300, 'USD', '[]', '[]', '2026-01-01T00:00:00Z',
                       'paid', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z',
                       '2026-01-01T00:00:00Z');
             INSERT INTO market_service_intervals (
                id, contract_id, state, observation_reason, started_at, ended_at,
                elapsed_seconds, trial_seconds, billable_seconds, amount_units,
                invoice_id, created_at, updated_at
             ) VALUES
                ('credit-backfill-interval-1', 'credit-backfill-contract', 'healthy', 'test',
                 '2026-01-01T00:00:00Z', '2026-01-01T00:01:00Z', 60, 0, 60, 100,
                 'credit-backfill-invoice', '2026-01-01T00:01:00Z', '2026-01-01T00:01:00Z'),
                ('credit-backfill-interval-2', 'credit-backfill-contract', 'healthy', 'test',
                 '2026-01-01T00:01:00Z', '2026-01-01T00:02:00Z', 60, 0, 60, 200,
                 'credit-backfill-invoice', '2026-01-01T00:02:00Z', '2026-01-01T00:02:00Z');
             INSERT INTO market_accrual_entries (
                id, account_id, contract_id, interval_id, currency, daily_rate_minor,
                billable_seconds, amount_units, status, invoice_id, created_at, updated_at
             ) VALUES
                ('credit-backfill-accrual-1', 'credit-backfill-account',
                 'credit-backfill-contract', 'credit-backfill-interval-1', 'USD', 100, 60,
                 100, 'invoiced', 'credit-backfill-invoice', '2026-01-01T00:01:00Z',
                 '2026-01-01T00:01:00Z'),
                ('credit-backfill-accrual-2', 'credit-backfill-account',
                 'credit-backfill-contract', 'credit-backfill-interval-2', 'USD', 100, 60,
                 200, 'invoiced', 'credit-backfill-invoice', '2026-01-01T00:02:00Z',
                 '2026-01-01T00:02:00Z');
             INSERT INTO market_credit_notes (
                id, account_id, invoice_id, kind, amount_units, amount_minor, currency,
                reason, status, created_by_user_id, created_by_email, created_at
             ) VALUES
                ('credit-backfill-service-note', 'credit-backfill-account',
                 'credit-backfill-invoice', 'service_credit', 150, 1, 'USD', 'service credit',
                 'applied', 'credit-backfill-supplier', 'supplier@example.com',
                 '2026-01-01T00:03:00Z'),
                ('credit-backfill-refund-note', 'credit-backfill-account',
                 'credit-backfill-invoice', 'external_refund', 75, 1, 'USD', 'external refund',
                 'recorded', 'credit-backfill-supplier', 'supplier@example.com',
                 '2026-01-01T00:04:00Z');",
        )
        .expect("seed historical invoice credits");

        apply(&conn).expect("upgrade historical invoice credits");

        let credits = conn
            .prepare(
                "SELECT id, credited_units FROM market_accrual_entries
                 WHERE invoice_id = 'credit-backfill-invoice' ORDER BY created_at, id",
            )
            .expect("prepare migrated accrual credits")
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .expect("query migrated accrual credits")
            .collect::<Result<Vec<_>, _>>()
            .expect("read migrated accrual credits");
        assert_eq!(
            credits,
            vec![
                ("credit-backfill-accrual-1".into(), 100),
                ("credit-backfill-accrual-2".into(), 125),
            ]
        );
    }

    #[test]
    fn migration_20_canonicalizes_free_access_and_enforces_market_exclusion() {
        let conn = memory_connection();
        // Seed at v18 so `apply` runs the v19 archive finalizer before v20.
        // The raw test helper intentionally does not execute Rust post-hooks.
        install_schema_through(&conn, 18);
        conn.execute_batch(
            "INSERT INTO shares
                (share_id, capacity_pool_id, installation_id, share_name, owner_email,
                 for_sale, app_type, token_limit, parallel_limit, tokens_used,
                 requests_count, share_status, created_at, expires_at, updated_at)
             VALUES
                ('share-free', 'pool-free', 'installation-free', 'Free', 'owner@example.com',
                 'Free', 'codex', -1, -1, 0, 0, 'active', 'now', '2099-01-01T00:00:00Z', 'now'),
                ('share-listed', 'pool-listed', 'installation-listed', 'Listed', 'owner@example.com',
                 'Free', 'codex', -1, -1, 0, 0, 'active', 'now', '2099-01-01T00:00:00Z', 'now'),
                ('share-subscribed', 'pool-subscribed', 'installation-subscribed', 'Subscribed', 'owner@example.com',
                 'Free', 'codex', -1, -1, 0, 0, 'active', 'now', '2099-01-01T00:00:00Z', 'now'),
                ('share-yes', 'pool-yes', 'installation-yes', 'Legacy yes', 'owner@example.com',
                 'Yes', 'codex', -1, -1, 0, 0, 'active', 'now', '2099-01-01T00:00:00Z', 'now');
             INSERT INTO share_market_listings
                (id, share_id, installation_id, owner_user_id, owner_email, status,
                 deleted_at, created_at, updated_at)
             VALUES
                ('listing-existing', 'share-listed', 'installation-listed', 'owner-user',
                 'owner@example.com', 'active', NULL, 'now', 'now'),
                ('listing-subscribed', 'share-subscribed', 'installation-subscribed', 'owner-user',
                 'owner@example.com', 'closed', NULL, 'now', 'now');
             INSERT INTO share_market_seats
                (id, listing_id, position, status, token_period_json, offer_revision,
                 created_at, updated_at)
             VALUES ('seat-subscribed', 'listing-subscribed', 1, 'occupied', '{}', 1,
                     'now', 'now');
             INSERT INTO share_market_subscriptions
                (id, seat_id, listing_id, share_id, installation_id, entitlement_id,
                 owner_user_id, owner_email, renter_user_id, renter_email, status,
                 token_period_json, offer_revision, created_at, updated_at)
             VALUES ('subscription-active', 'seat-subscribed', 'listing-subscribed',
                     'share-subscribed', 'installation-subscribed', 'entitlement-active',
                     'owner-user', 'owner@example.com', 'renter-active',
                     'renter@example.com', 'active', '{}', 1, 'now', 'now');",
        )
        .expect("seed access-policy migration");

        apply(&conn).expect("apply access-policy migration");

        let policies = conn
            .prepare(
                "SELECT share_id, free_access, share_access_policy_version, for_sale
                   FROM shares ORDER BY share_id",
            )
            .expect("prepare migrated policies")
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .expect("query migrated policies")
            .collect::<Result<Vec<_>, _>>()
            .expect("read migrated policies");
        assert_eq!(
            policies,
            vec![
                ("share-free".into(), 1, 1, "No".into()),
                ("share-listed".into(), 0, 1, "No".into()),
                ("share-subscribed".into(), 0, 1, "No".into()),
                ("share-yes".into(), 0, 1, "No".into()),
            ]
        );

        assert!(
            conn.execute(
                "UPDATE shares SET free_access = 1 WHERE share_id = 'share-listed'",
                []
            )
            .is_err()
        );
        assert!(
            conn.execute(
                "UPDATE shares SET free_access = 1 WHERE share_id = 'share-subscribed'",
                [],
            )
            .is_err()
        );
        assert!(
            conn.execute(
                "INSERT INTO share_market_listings
                    (id, share_id, installation_id, owner_user_id, owner_email, status,
                     deleted_at, created_at, updated_at)
                 VALUES ('listing-free', 'share-free', 'installation-free', 'owner-user',
                         'owner@example.com', 'active', NULL, 'now', 'now')",
                [],
            )
            .is_err()
        );

        conn.execute_batch(
            "INSERT INTO share_market_listings
                (id, share_id, installation_id, owner_user_id, owner_email, status,
                 deleted_at, created_at, updated_at)
             VALUES ('listing-closed', 'share-free', 'installation-free', 'owner-user',
                     'owner@example.com', 'closed', NULL, 'now', 'now');
             INSERT INTO share_market_seats
                (id, listing_id, position, status, token_period_json, offer_revision,
                 created_at, updated_at)
             VALUES ('seat-released', 'listing-closed', 1, 'available', '{}', 1, 'now', 'now');
             INSERT INTO share_market_subscriptions
                (id, seat_id, listing_id, share_id, installation_id, entitlement_id,
                 owner_user_id, owner_email, renter_user_id, renter_email, status,
                 token_period_json, offer_revision, created_at, updated_at)
             VALUES ('subscription-released', 'seat-released', 'listing-closed', 'share-free',
                     'installation-free', 'entitlement-released', 'owner-user',
                     'owner@example.com', 'renter-user', 'renter@example.com', 'released',
                     '{}', 1, 'now', 'now');",
        )
        .expect("seed inactive market rows for public free Share");
        assert!(
            conn.execute(
                "UPDATE share_market_listings SET status = 'active' WHERE id = 'listing-closed'",
                [],
            )
            .is_err()
        );
        assert!(
            conn.execute(
                "UPDATE share_market_subscriptions SET status = 'active'
                  WHERE id = 'subscription-released'",
                [],
            )
            .is_err()
        );
    }

    #[test]
    fn migration_19_archive_is_verified_before_21_physical_retirement() {
        let conn = memory_connection();
        install_schema_through(&conn, 18);
        conn.execute_batch(
            "INSERT INTO router_markets
                (id, display_name, email, subdomain, public_base_url,
                 created_at, updated_at, last_seen_at)
             VALUES ('legacy-market', 'Legacy Market', 'legacy@example.com', 'legacy',
                     'https://legacy.example.com', 'now', 'now', 'now');
             INSERT INTO public_hosts
                (label, route_id, kind, subject_id, target_lane_id, lifecycle,
                 revision, created_at, updated_at)
             VALUES ('legacy-market-host', 'market:legacy', 'market', 'legacy-market',
                     'legacy-market', 'active', 1, 'now', 'now');
             INSERT INTO market_notification_emails
                (id, market_email, kind, to_email, locale, payload_json, status, created_at)
             VALUES ('legacy-mail', 'legacy@example.com', 'topup_paid', 'buyer@example.com',
                     'en', '{}', 'sent', 'now');
             INSERT INTO market_request_logs
                (request_id, market_id, market_email, market_subdomain, status,
                 created_at, synced_at)
             VALUES ('req_legacy_archive', 'legacy-market', 'legacy@example.com', 'legacy',
                     'settled', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
             INSERT INTO market_disabled_shares
                (market_email, share_id, disabled_by_email, created_at, updated_at)
             VALUES ('legacy@example.com', 'share-legacy', 'legacy@example.com', 'now', 'now');
             INSERT INTO market_share_model_failure_state
                (market_email, share_id, app_type, requested_model, last_status,
                 last_checked_at, updated_at)
             VALUES ('legacy@example.com', 'share-legacy', 'codex', 'gpt-5', 'failed', 1, 1);
             INSERT INTO market_share_runtime_states
                (market_email, share_id, scope, kind, created_at, updated_at)
             VALUES ('legacy@example.com', 'share-legacy', 'share', 'cooldown', 'now', 'now');",
        )
        .expect("seed legacy Token Market rows");

        apply(&conn).expect("apply archive and physical retirement migrations");

        for table in [
            "router_markets",
            "market_notification_emails",
            "market_request_logs",
            "market_disabled_shares",
            "market_share_model_failure_state",
            "market_share_runtime_states",
            "legacy_token_market_archive_manifest",
            "legacy_token_market_router_markets",
            "legacy_token_market_public_hosts",
            "legacy_token_market_notification_emails",
            "legacy_token_market_request_logs",
            "legacy_token_market_disabled_shares",
            "legacy_token_market_share_model_failure_state",
            "legacy_token_market_share_runtime_states",
        ] {
            let table_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master
                     WHERE type = 'table' AND name = ?1",
                    params![table],
                    |row| row.get(0),
                )
                .unwrap_or_else(|error| panic!("inspect retired table {table}: {error}"));
            assert_eq!(table_count, 0, "retired table still exists: {table}");
        }

        let live_market_hosts: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM public_hosts WHERE kind = 'market'",
                [],
                |row| row.get(0),
            )
            .expect("count live market hosts");
        assert_eq!(live_market_hosts, 0);
        let live_host_kind_rejected = conn.execute(
            "INSERT INTO public_hosts
                (label, route_id, kind, subject_id, target_lane_id, lifecycle,
                 revision, created_at, updated_at)
             VALUES ('new-market-host', 'market:new', 'market', 'new-market',
                     'new-market', 'active', 1, 'now', 'now')",
            [],
        );
        assert!(live_host_kind_rejected.is_err());

        let legacy_observations: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM capacity_request_observations
                 WHERE request_id = 'req_legacy_archive'
                    OR source_kind = 'legacy_token_market'",
                [],
                |row| row.get(0),
            )
            .expect("count retired observations");
        assert_eq!(legacy_observations, 0);

        conn.execute(
            "INSERT INTO gateway_request_observations (
                request_id, gateway_id, request_agent, requested_model,
                actual_model, actual_model_source, status, created_at, observed_at
             ) VALUES ('req_gateway_identity', 'gateway-identity', 'codex',
                       'gpt-5', 'gpt-5', 'official', 'success', 'now', 'now')",
            [],
        )
        .expect("insert Gateway observation fixture");
        let projected_identity: (Option<String>, Option<String>, String) = conn
            .query_row(
                "SELECT gateway_id, user_email, source_kind
                   FROM capacity_request_observations
                  WHERE request_id = 'req_gateway_identity'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("read Gateway compatibility view");
        assert_eq!(
            projected_identity,
            (Some("gateway-identity".into()), None, "gateway".into())
        );

        let before: (i64, i64, String) = conn
            .query_row(
                "SELECT source_rows, retained_rows, retired_at
                   FROM data_retirement_audit
                  WHERE component = 'router-local-capacity-market-v1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("read retirement receipt");
        assert_eq!(before.0, 1);
        assert_eq!(before.1, 0);

        apply(&conn).expect("repeat retirement migration");
        let after: (i64, i64, String) = conn
            .query_row(
                "SELECT source_rows, retained_rows, retired_at
                   FROM data_retirement_audit
                  WHERE component = 'router-local-capacity-market-v1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("read repeated retirement receipt");
        assert_eq!(before, after);
    }

    #[test]
    fn migration_21_retains_only_identified_share_users() {
        let conn = memory_connection();
        install_schema_through(&conn, 18);
        conn.execute_batch(
            "INSERT INTO shares (
                 share_id, capacity_pool_id, installation_id, share_name, owner_email,
                 app_type, token_limit, parallel_limit, tokens_used, requests_count,
                 share_status, created_at, expires_at, user_grants_json, updated_at
             ) VALUES (
                 'share-known', 'pool-known', 'installation-known', 'Known Share',
                 'owner@example.com', 'codex', -1, 3, 0, 0, 'active', 'now',
                 '9999-12-31T23:59:59Z',
                 '{\"grant@example.com\":{\"email\":\"grant@example.com\",\"role\":\"shareto\",\"active\":false}}',
                 'now'
             );
             INSERT INTO users (id, email_normalized, status, created_at, last_login_at)
             VALUES ('known-user', 'known@example.com', 'active', 'now', 'now');
             INSERT INTO market_request_logs (
                 request_id, market_id, market_email, market_subdomain, user_email,
                 share_id, model, request_agent, status, created_at, synced_at
             ) VALUES
                 ('req-owner', 'legacy-market', 'legacy@example.com', 'legacy',
                  'owner@example.com', 'share-known', 'gpt-5', 'codex', 'settled',
                  '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
                 ('req-grant', 'legacy-market', 'legacy@example.com', 'legacy',
                  'grant@example.com', 'share-known', 'gpt-5', 'codex', 'settled',
                  '2026-01-01T00:00:01Z', '2026-01-01T00:00:01Z'),
                 ('req-known', 'legacy-market', 'legacy@example.com', 'legacy',
                  'known@example.com', 'share-known', 'gpt-5', 'codex', 'settled',
                  '2026-01-01T00:00:02Z', '2026-01-01T00:00:02Z'),
                 ('req-unknown', 'legacy-market', 'legacy@example.com', 'legacy',
                  'unknown@example.com', 'share-known', 'gpt-5', 'codex', 'settled',
                  '2026-01-01T00:00:03Z', '2026-01-01T00:00:03Z');",
        )
        .expect("seed identified and unidentified legacy observations");

        apply(&conn).expect("apply identification-aware retirement migration");

        let retained: Vec<(String, Option<String>)> = conn
            .prepare(
                "SELECT request_id, user_email
                   FROM share_request_logs
                  ORDER BY request_id",
            )
            .expect("prepare retained Share observations")
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .expect("query retained Share observations")
            .collect::<Result<Vec<_>, _>>()
            .expect("read retained Share observations");
        assert_eq!(
            retained,
            vec![
                (
                    "req-grant".to_string(),
                    Some("grant@example.com".to_string())
                ),
                (
                    "req-known".to_string(),
                    Some("known@example.com".to_string())
                ),
                (
                    "req-owner".to_string(),
                    Some("owner@example.com".to_string())
                ),
            ]
        );

        let receipt: (i64, i64) = conn
            .query_row(
                "SELECT source_rows, retained_rows
                   FROM data_retirement_audit
                  WHERE component = 'router-local-capacity-market-v1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("read identification-aware retirement receipt");
        assert_eq!(receipt, (4, 3));
    }

    #[test]
    fn migration_21_rejects_a_tampered_migration_19_archive() {
        let conn = memory_connection();
        install_schema_through(&conn, 18);
        conn.execute_batch(
            "INSERT INTO router_markets
                (id, display_name, email, subdomain, public_base_url,
                 created_at, updated_at, last_seen_at)
             VALUES ('legacy-market', 'Legacy Market', 'legacy@example.com', 'legacy',
                     'https://legacy.example.com', 'now', 'now', 'now');",
        )
        .expect("seed legacy Token Market row");

        let (version, migration_19) = MIGRATIONS
            .iter()
            .copied()
            .find(|(version, _)| *version == LEGACY_TOKEN_MARKET_RETIREMENT_VERSION)
            .expect("migration 19 exists");
        conn.execute_batch(migration_19)
            .expect("apply migration 19 SQL");
        populate_legacy_token_market_archive_checksums(&conn)
            .expect("finalize migration 19 archive checksums");
        ensure_legacy_token_market_archive_is_read_only(&conn).expect("lock migration 19 archive");
        conn.execute(
            "INSERT INTO schema_migrations (version, checksum, applied_at)
             VALUES (?1, ?2, 'test')",
            params![version, migration_checksum(migration_19)],
        )
        .expect("record migration 19");
        check_compatibility(&conn).expect("untampered migration 19 archive is compatible");

        conn.execute_batch(
            "DROP TRIGGER legacy_token_market_archive_router_markets_read_only_update;
             UPDATE legacy_token_market_router_markets SET display_name = 'tampered';",
        )
        .expect("simulate an operator bypassing an archive trigger");
        let error = apply(&conn).expect_err("migration 21 must reject a corrupted archive");
        assert!(error.to_string().contains("archive verification failed"));

        let migration_21_rows: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version = ?1",
                params![LEGACY_TOKEN_MARKET_PHYSICAL_RETIREMENT_VERSION],
                |row| row.get(0),
            )
            .expect("inspect migration 21 history");
        assert_eq!(migration_21_rows, 0);
        let archived_rows: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM legacy_token_market_router_markets",
                [],
                |row| row.get(0),
            )
            .expect("archive remains available after rejected retirement");
        assert_eq!(archived_rows, 1);
    }

    #[test]
    fn migration_63_preserves_approved_wallet_cutover_and_opens_new_trading_by_default() {
        let conn = memory_connection();
        install_schema_through(&conn, 62);
        let approved_at = "2026-10-16T00:00:00Z";
        conn.execute(
            "UPDATE market_finance_control SET mode = 'enabled', cutover_approved_at = ?1
             WHERE id = 1",
            params![approved_at],
        )
        .unwrap();

        apply(&conn).unwrap();
        let state: (String, String, bool, bool) = conn
            .query_row(
                "SELECT mode, cutover_approved_at, new_orders_paused,
                        new_withdrawals_paused FROM market_finance_control WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(state, ("enabled".into(), approved_at.into(), false, false));
        check_compatibility(&conn).unwrap();
    }

    #[test]
    fn migration_64_adds_recovery_evidence_without_changing_existing_topups() {
        let conn = memory_connection();
        install_schema_through(&conn, 63);
        conn.execute(
            "INSERT INTO market_payment_channels
             (id, gateway_kind, display_name, enabled, current_revision, created_at, updated_at)
             VALUES ('channel', 'dujiaopay', 'Gateway', 1, 1, '2026-10-01', '2026-10-01')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_payment_channel_revisions
             (channel_id, revision, merchant_id, merchant_fingerprint, api_key_id,
              api_secret_ciphertext, api_secret_nonce, webhook_secret_ciphertext,
              webhook_secret_nonce, key_version, verified_at, created_at)
             VALUES ('channel', 1, 'merchant', 'fingerprint', 'key',
                     'api-cipher', 'api-nonce', 'webhook-cipher', 'webhook-nonce',
                     1, '2026-10-01', '2026-10-01')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_topup_orders
             (id, user_id, channel_id, channel_revision, merchant_fingerprint,
              merchant_order_id, idempotency_key, request_fingerprint, amount_minor,
              status, created_at, updated_at)
             VALUES ('order', 'buyer', 'channel', 1, 'fingerprint',
                     'router-00000000000000000000000000000001', 'request-key',
                     'channel:100', 100, 'review_required', '2026-10-01', '2026-10-02')",
            [],
        )
        .unwrap();
        apply(&conn).unwrap();
        let status: String = conn
            .query_row(
                "SELECT status FROM market_topup_orders WHERE id = 'order'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "review_required");
        conn.execute(
            "INSERT INTO market_topup_recovery_decisions
             (id, order_id, actor_user_id, gateway_order_id, gateway_status,
              gateway_checked_at, evidence_sha256, review_case_codes_json,
              manual_reference, manual_confirmed, reason_code, created_at)
             VALUES ('decision', 'order', 'owner', 'gateway', 'expired',
                     '2026-10-03', 'sha256', '[]', 'merchant-case-1234', 1,
                     'historical_merchant_review', '2026-10-03')",
            [],
        )
        .unwrap();
        check_compatibility(&conn).unwrap();
    }

    #[test]
    fn migration_65_does_not_arm_existing_topups_for_automatic_cancellation() {
        let conn = memory_connection();
        install_schema_through(&conn, 64);
        conn.execute(
            "INSERT INTO market_payment_channels
             (id, gateway_kind, display_name, enabled, current_revision, created_at, updated_at)
             VALUES ('channel', 'dujiaopay', 'Gateway', 1, 1, '2026-10-01', '2026-10-01')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_payment_channel_revisions
             (channel_id, revision, merchant_id, merchant_fingerprint, api_key_id,
              api_secret_ciphertext, api_secret_nonce, webhook_secret_ciphertext,
              webhook_secret_nonce, key_version, verified_at, created_at)
             VALUES ('channel', 1, 'merchant', 'fingerprint', 'key',
                     'api-cipher', 'api-nonce', 'webhook-cipher', 'webhook-nonce',
                     1, '2026-10-01', '2026-10-01')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_topup_orders
             (id, user_id, channel_id, channel_revision, merchant_fingerprint,
              merchant_order_id, idempotency_key, request_fingerprint, amount_minor,
              status, created_at, updated_at)
             VALUES ('old-order', 'buyer', 'channel', 1, 'fingerprint',
                     'router-00000000000000000000000000000001', 'request-key',
                     'channel:100', 100, 'pending', '2026-10-01', '2026-10-02')",
            [],
        )
        .unwrap();

        apply(&conn).unwrap();
        let migrated: (String, Option<String>) = conn
            .query_row(
                "SELECT status, auto_close_at FROM market_topup_orders WHERE id = 'old-order'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(migrated, ("pending".into(), None));
        check_compatibility(&conn).unwrap();
    }

    #[test]
    fn migration_66_preserves_existing_topups_without_marking_them_abandoned() {
        let conn = memory_connection();
        install_schema_through(&conn, 65);
        conn.execute(
            "INSERT INTO market_payment_channels
             (id, gateway_kind, display_name, enabled, current_revision, created_at, updated_at)
             VALUES ('channel', 'dujiaopay', 'Gateway', 1, 1, '2026-10-01', '2026-10-01')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_payment_channel_revisions
             (channel_id, revision, merchant_id, merchant_fingerprint, api_key_id,
              api_secret_ciphertext, api_secret_nonce, webhook_secret_ciphertext,
              webhook_secret_nonce, key_version, verified_at, created_at)
             VALUES ('channel', 1, 'merchant', 'fingerprint', 'key',
                     'api-cipher', 'api-nonce', 'webhook-cipher', 'webhook-nonce',
                     1, '2026-10-01', '2026-10-01')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_topup_orders
             (id, user_id, channel_id, channel_revision, merchant_fingerprint,
              merchant_order_id, idempotency_key, request_fingerprint, amount_minor,
              status, checkout_url, created_at, updated_at)
             VALUES ('old-order', 'buyer', 'channel', 1, 'fingerprint',
                     'router-00000000000000000000000000000001', 'request-key',
                     'channel:100', 100, 'pending',
                     'https://www.dujiaopay.com/checkout/ct_old', '2026-10-01', '2026-10-02')",
            [],
        )
        .unwrap();
        apply(&conn).unwrap();
        let migrated: (String, String, Option<String>) = conn
            .query_row(
                "SELECT status, checkout_url, buyer_abandoned_at
                 FROM market_topup_orders WHERE id = 'old-order'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(migrated.0, "pending");
        assert!(migrated.1.ends_with("/ct_old"));
        assert!(migrated.2.is_none());
        check_compatibility(&conn).unwrap();
    }

    #[test]
    fn migration_67_adds_redacted_gateway_observations_without_rewriting_orders() {
        let conn = memory_connection();
        install_schema_through(&conn, 66);
        let before: i64 = conn
            .query_row("SELECT COUNT(*) FROM market_topup_orders", [], |row| {
                row.get(0)
            })
            .unwrap();
        apply(&conn).unwrap();
        let table_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master
             WHERE type = 'table' AND name = 'market_topup_gateway_observations')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let after: i64 = conn
            .query_row("SELECT COUNT(*) FROM market_topup_orders", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(table_exists);
        assert_eq!(after, before);
        check_compatibility(&conn).unwrap();
    }

    #[test]
    fn migration_68_adds_buyer_check_progress_without_rewriting_orders() {
        let conn = memory_connection();
        install_schema_through(&conn, 67);
        let before: i64 = conn
            .query_row("SELECT COUNT(*) FROM market_topup_orders", [], |row| {
                row.get(0)
            })
            .unwrap();
        apply(&conn).unwrap();
        let columns = conn
            .prepare("PRAGMA table_info(market_topup_orders)")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        for expected in [
            "buyer_recheck_requested_at",
            "buyer_recheck_completed_at",
            "buyer_recheck_result",
        ] {
            assert!(
                columns.iter().any(|column| column == expected),
                "{expected}"
            );
        }
        let after: i64 = conn
            .query_row("SELECT COUNT(*) FROM market_topup_orders", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(after, before);
        check_compatibility(&conn).unwrap();
    }

    #[test]
    fn migration_140_preserves_sealed_postings_and_starts_with_no_vouchers() {
        let conn = memory_connection();
        install_schema_through(&conn, 139);
        let user = crate::market_finance_auth::test_session(&conn, "pre-voucher");
        let journal = crate::market_wallet::credit_verified_topup_tx(
            &conn,
            &user.user_id,
            "original-topup",
            100,
            "original-receipt",
            "2026-11-01T12:00:00Z",
        )
        .unwrap();
        let postings = |c: &Connection| {
            c.prepare("SELECT id,account_kind,subject_id,signed_units FROM market_journal_postings WHERE journal_id=?1 ORDER BY id").unwrap()
            .query_map(params![journal.id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?))).unwrap().collect::<crate::db::Result<Vec<_>>>().unwrap()
        };
        let prior = postings(&conn);
        assert_eq!(prior.len(), 2);
        apply(&conn).unwrap();
        assert_eq!(postings(&conn), prior);
        assert_eq!(
            conn.query_row(
                "SELECT posting_count FROM market_journal_seals WHERE journal_id=?1",
                params![journal.id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            2
        );
        assert!(
            conn.execute(
                "UPDATE market_journal_postings SET signed_units=1 WHERE journal_id=?1",
                params![journal.id]
            )
            .is_err()
        );
        assert!(conn.execute("INSERT INTO market_journal_postings(id,journal_id,account_kind,subject_id,asset_code,signed_units,created_at) VALUES('late',?1,'voucher_outstanding','card','USD',1,'later')",params![journal.id]).is_err());
        // Migration 142 completes the cutover when C2C retires. The legacy
        // voucher switch columns stay 0; nothing reads them any more.
        assert_eq!(conn.query_row("SELECT cutover*10+issuing+trading+exporting+(SELECT COUNT(*) FROM market_voucher_cards) FROM market_voucher_policy",[],|r|r.get::<_,i64>(0)).unwrap(),10);
    }

    #[test]
    fn migration_139_rebuilds_routes_with_agent_layers_and_keeps_candidates() {
        let conn = memory_connection();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        install_schema_through(&conn, 138);
        conn.execute_batch(
            "INSERT INTO users (id, email_normalized, created_at, last_login_at)
             VALUES ('layer-user', 'layer@example.com', 'now', 'now');
             INSERT INTO user_model_routes
                (id, user_id, app_type, requested_model, target_share_id, created_at, updated_at)
             VALUES
                ('route-a', 'layer-user', 'codex', 'gpt-5', 'share-1', 'c1', 'u1'),
                ('route-b', 'layer-user', 'codex', '*', 'share-2', 'c2', 'u2');
             INSERT INTO user_model_route_candidates
                (id, route_id, target_share_id, priority, created_at, updated_at)
             VALUES
                ('cand-1', 'route-a', 'share-3', 1, 'c', 'u'),
                ('cand-2', 'route-a', 'share-4', 2, 'c', 'u'),
                ('cand-3', 'route-b', 'share-5', 1, 'c', 'u');",
        )
        .expect("seed routes before the layer migration");
        let foreign_keys: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .unwrap();
        assert_eq!(
            foreign_keys, 1,
            "the rebuild must survive enforced foreign keys"
        );

        apply(&conn).expect("upgrade through the agent layer schema");

        let routes = conn
            .prepare(
                "SELECT id, agent_key, app_type, requested_model, target_share_id, created_at
                 FROM user_model_routes ORDER BY id",
            )
            .unwrap()
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                ))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(
            routes,
            vec![
                (
                    "route-a".into(),
                    String::new(),
                    "codex".into(),
                    "gpt-5".into(),
                    "share-1".into(),
                    "c1".into()
                ),
                (
                    "route-b".into(),
                    String::new(),
                    "codex".into(),
                    "*".into(),
                    "share-2".into(),
                    "c2".into()
                ),
            ]
        );
        let candidates = conn
            .prepare(
                "SELECT id, route_id, target_share_id, priority
                 FROM user_model_route_candidates ORDER BY route_id, priority",
            )
            .unwrap()
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(
            candidates,
            vec![
                ("cand-1".into(), "route-a".into(), "share-3".into(), 1),
                ("cand-2".into(), "route-a".into(), "share-4".into(), 2),
                ("cand-3".into(), "route-b".into(), "share-5".into(), 1),
            ]
        );
        for index in [
            "idx_user_model_routes_target",
            "idx_user_model_route_candidates_route",
        ] {
            let present: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                    crate::db::params![index],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(present, 1, "{index} must be rebuilt");
        }
        let temp_left: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_temp_master
                 WHERE name = 'user_model_route_candidates_backup'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(temp_left, 0);

        // The same model may now exist once per layer, still once per layer.
        conn.execute(
            "INSERT INTO user_model_routes
                (id, user_id, agent_key, app_type, requested_model, target_share_id, created_at, updated_at)
             VALUES ('route-grok', 'layer-user', 'grok', 'codex', 'gpt-5', 'share-9', 'c', 'u')",
            [],
        )
        .expect("an agent layer may reuse a default-layer model key");
        assert!(
            conn.execute(
                "INSERT INTO user_model_routes
                    (id, user_id, agent_key, app_type, requested_model, target_share_id, created_at, updated_at)
                 VALUES ('route-grok-2', 'layer-user', 'grok', 'codex', 'gpt-5', 'share-8', 'c', 'u')",
                [],
            )
            .is_err(),
            "one rule per (user, agent, app, model)"
        );
        assert!(
            conn.execute(
                "INSERT INTO user_model_routes
                    (id, user_id, agent_key, app_type, requested_model, target_share_id, created_at, updated_at)
                 VALUES ('route-bad', 'layer-user', 'cursor', 'codex', 'x', 'share-8', 'c', 'u')",
                [],
            )
            .is_err(),
            "unknown agent keys are rejected by the CHECK"
        );
        assert!(
            conn.execute(
                "INSERT INTO user_model_routing_agents
                    (user_id, agent_key, enabled, strict, created_at, updated_at)
                 VALUES ('layer-user', '', 1, 0, 'c', 'u')",
                [],
            )
            .is_err(),
            "the default layer has no settings row"
        );
        // Cascades still run from users through routes to candidates.
        conn.execute("DELETE FROM users WHERE id = 'layer-user'", [])
            .unwrap();
        let left: i64 = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM user_model_routes)
                      + (SELECT COUNT(*) FROM user_model_route_candidates)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn migration_141_turns_on_fingerprint_routing_only_for_the_untouched_default() {
        let read = |conn: &Connection| {
            conn.query_row(
                "SELECT detection_mode, version FROM model_hub_agent_policy WHERE id = 1",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )
            .unwrap()
        };
        let conn = memory_connection();
        install_schema_through(&conn, 140);
        assert_eq!(read(&conn), ("observe".into(), 1));
        upgrade_schema_through(&conn, 141);
        assert_eq!(read(&conn), ("route".into(), 2));

        // An Owner who already chose a mode keeps it, even if it is observe.
        let conn = memory_connection();
        install_schema_through(&conn, 140);
        conn.execute(
            "UPDATE model_hub_agent_policy
             SET version = 3, detection_mode = 'observe', updated_by = 'admin-1'
             WHERE id = 1",
            [],
        )
        .unwrap();
        upgrade_schema_through(&conn, 141);
        assert_eq!(read(&conn), ("observe".into(), 3));
    }

    #[test]
    fn migration_142_retires_c2c_only_after_every_order_is_settled() {
        let conn = memory_connection();
        install_schema_through(&conn, C2C_RETIREMENT_VERSION - 1);
        let at = "2026-11-30T00:00:00Z";
        for user in ["owner", "handler", "seller"] {
            conn.execute(
                "INSERT INTO users(id,email_normalized,status,email_verified_at,created_at,last_login_at)
                 VALUES(?1,?2,'active',?3,?3,?3)",
                params![user, format!("{user}@example.test"), at],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO market_c2c_dispute_handlers(user_id,version,enabled,granted_by,updated_at)
             VALUES('handler',2,1,'owner',?1)",
            params![at],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_c2c_sellers(user_id,version,enabled,suspended,display_name,currency,price_bps,min_minor,max_minor,created_at,updated_at)
             VALUES('seller',3,0,1,'Seller','USD',10000,100,10000,?1,?1)",
            params![at],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO market_finance_reconciliation_cases(id,code,object_kind,object_id,status,created_at)
             VALUES('case','c2c_evidence_mismatch','c2c_order','order','open',?1)",
            params![at],
        )
        .unwrap();

        let error = validate_c2c_retirement(&conn).unwrap_err().to_string();
        assert!(error.contains("1 open C2C reconciliation case"), "{error}");

        conn.execute(
            "UPDATE market_finance_reconciliation_cases SET status='resolved', resolved_at=?1 WHERE id='case'",
            params![at],
        )
        .unwrap();
        upgrade_schema_through(&conn, C2C_RETIREMENT_VERSION);
        apply(&conn).unwrap();

        let handler: (i64, bool, String) = conn
            .query_row(
                "SELECT version,enabled,granted_by FROM market_voucher_dispute_handlers WHERE user_id='handler'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(handler, (2, true, "owner".into()));
        let suspended: bool = conn
            .query_row(
                "SELECT suspended FROM market_voucher_seller_suspensions WHERE user_id='seller'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(suspended);
        let (cutover, issuing): (bool, bool) = conn
            .query_row(
                "SELECT cutover,issuing FROM market_voucher_policy WHERE id=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert!(cutover && !issuing);
        let c2c_enabled: bool = conn
            .query_row(
                "SELECT enabled FROM market_c2c_policy WHERE id=1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!c2c_enabled);
    }
}
