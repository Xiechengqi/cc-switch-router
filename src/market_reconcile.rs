//! Independent journal/projection checks. A case is never treated as a
//! balancing entry: it stops new financial commitments until an Owner has
//! investigated the underlying immutable evidence.

use crate::db::{Connection, OptionalExtension, params};
use crate::error::AppError;
use crate::market_finance::provider_summary_tx;
use crate::market_wallet::reconcile_wallet_tx;
use uuid::Uuid;

fn db_error(context: &'static str) -> impl FnOnce(crate::db::Error) -> AppError {
    move |error| AppError::Internal(format!("{context} failed: {error}"))
}

/// A delayed transfer must match its balance reservation and, once released,
/// the immutable transfer it became.
const PENDING_TRANSFER_MISMATCH_SQL: &str = "SELECT p.id FROM market_wallet_pending_transfers p LEFT JOIN market_wallet_holds h ON h.id=p.hold_id
            WHERE h.id IS NULL OR h.user_id!=p.sender_user_id OR h.amount_units!=p.amount_units
               OR h.source_kind!='wallet_transfer_pending' OR h.source_id!=p.id
               OR (p.status='pending' AND (h.status!='active' OR h.remaining_units!=p.amount_units))
               OR (p.status!='pending' AND h.status='active')
               OR (p.status='released' AND NOT EXISTS(SELECT 1 FROM market_wallet_transfers t WHERE t.id=p.id
                    AND t.sender_user_id=p.sender_user_id AND t.recipient_user_id=p.recipient_user_id
                    AND t.amount_units=p.amount_units AND t.quote_id=p.quote_id AND t.authorization_id=p.authorization_id
                    AND t.created_at=p.created_at))
               OR (p.status!='released' AND EXISTS(SELECT 1 FROM market_wallet_transfers t WHERE t.id=p.id))";
const PENDING_TRANSFER_MISMATCH_LIMITED: &str = concat!("SELECT p.id FROM market_wallet_pending_transfers p LEFT JOIN market_wallet_holds h ON h.id=p.hold_id
            WHERE h.id IS NULL OR h.user_id!=p.sender_user_id OR h.amount_units!=p.amount_units
               OR h.source_kind!='wallet_transfer_pending' OR h.source_id!=p.id
               OR (p.status='pending' AND (h.status!='active' OR h.remaining_units!=p.amount_units))
               OR (p.status!='pending' AND h.status='active')
               OR (p.status='released' AND NOT EXISTS(SELECT 1 FROM market_wallet_transfers t WHERE t.id=p.id
                    AND t.sender_user_id=p.sender_user_id AND t.recipient_user_id=p.recipient_user_id
                    AND t.amount_units=p.amount_units AND t.quote_id=p.quote_id AND t.authorization_id=p.authorization_id
                    AND t.created_at=p.created_at))
               OR (p.status!='released' AND EXISTS(SELECT 1 FROM market_wallet_transfers t WHERE t.id=p.id))", " LIMIT 100");

const CRITICAL_CODES: &[&str] = &[
    "wallet_projection_mismatch",
    "provider_liability_mismatch",
    "period_unfulfilled_mismatch",
    "journal_unsealed",
    "credited_topup_missing_evidence",
    "paid_payout_missing_evidence",
    "wallet_transfer_missing_evidence",
    "wallet_transfer_orphan_journal",
    "wallet_pending_transfer_mismatch",
    "wallet_transfer_return_missing_evidence",
    "wallet_transfer_return_orphan_journal",
    "financial_request_proof_invalid",
    "commission_evidence_mismatch",
    "commission_orphan_journal",
    "earning_conversion_missing_evidence",
    "earning_conversion_allocation_mismatch",
    "earning_conversion_orphan_journal",
    "c2c_evidence_mismatch",
    "c2c_orphan_journal",
    "voucher_card_mismatch",
    "voucher_order_mismatch",
    "voucher_batch_mismatch",
    "voucher_export_mismatch",
    "voucher_orphan_journal",
    "client_termination_evidence_mismatch",
    "client_termination_orphan_journal",
    "share_termination_evidence_mismatch",
    "share_termination_orphan_journal",
];

pub(crate) fn case_tx(
    conn: &Connection,
    code: &str,
    object_kind: &str,
    object_id: &str,
    now: &str,
) -> Result<usize, AppError> {
    conn.execute(
        "INSERT OR IGNORE INTO market_finance_reconciliation_cases
            (id, code, object_kind, object_id, status, created_at)
         VALUES (?1, ?2, ?3, ?4, 'open', ?5)",
        params![
            Uuid::new_v4().to_string(),
            code,
            object_kind,
            object_id,
            now
        ],
    )
    .map_err(db_error("open finance reconciliation case"))
}

pub(crate) fn critical_case_count_tx(conn: &Connection) -> Result<i64, AppError> {
    let placeholders = CRITICAL_CODES
        .iter()
        .map(|_| "?")
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT COUNT(*) FROM market_finance_reconciliation_cases
         WHERE status = 'open' AND code IN ({placeholders})"
    );
    let params = crate::db::params_from_iter(CRITICAL_CODES.iter().copied());
    conn.query_row(&sql, params, |row| row.get(0))
        .map_err(db_error("count critical finance cases"))
}

pub(crate) fn case_is_critical_tx(conn: &Connection, case_id: &str) -> Result<bool, AppError> {
    let code: Option<String> = conn
        .query_row(
            "SELECT code FROM market_finance_reconciliation_cases WHERE id = ?1",
            params![case_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error("read finance case code"))?;
    Ok(code.is_some_and(|code| CRITICAL_CODES.contains(&code.as_str())))
}

/// A money path touched by a new financial write. A critical case freezes
/// only the scopes whose invariant it protects; a broken journal seal still
/// freezes everything.
#[derive(Debug, Clone, Copy)]
pub(crate) enum FinanceScope<'a> {
    /// A buyer wallet (top-ups, holds, debits, refunds).
    User(&'a str),
    /// A Provider's earnings and historical payout evidence.
    Provider(&'a str),
    /// One platform contract and its periods.
    Contract(&'a str),
    /// External Provider payouts, including historical payout evidence.
    #[cfg(test)]
    Payouts,
}

pub(crate) const FINANCE_HOLD_CODE: &str = "MARKET_FINANCE_HOLD";

pub(crate) fn is_finance_hold(error: &AppError) -> bool {
    error.code() == Some(FINANCE_HOLD_CODE)
}

fn scope_blocked_tx(conn: &Connection, scope: FinanceScope<'_>) -> Result<bool, AppError> {
    let (predicate, id) = match scope {
        // An award can already have reached the Provider's ordinary wallet.
        // Protect both parties' wallet paths, not just earnings operations.
        FinanceScope::User(id) => ("(t.buyer_user_id=?1 OR t.provider_user_id=?1)", id),
        FinanceScope::Provider(id) => ("t.provider_user_id=?1", id),
        FinanceScope::Contract(id) => ("t.contract_id=?1", id),
        #[cfg(test)]
        FinanceScope::Payouts => ("0", ""),
    };
    let broken_termination: bool = conn
        .query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM market_finance_reconciliation_cases c
        JOIN client_market_terminations t ON t.id=c.object_id WHERE c.status='open'
        AND c.code='client_termination_evidence_mismatch' AND {predicate} AND ?1 IS NOT NULL)"
            ),
            params![id],
            |r| r.get(0),
        )
        .map_err(db_error("check Client termination finance scope"))?;
    if broken_termination {
        return Ok(true);
    }
    let broken_share:bool=conn.query_row(&format!("SELECT EXISTS(SELECT 1 FROM market_finance_reconciliation_cases c JOIN share_market_terminations t ON t.id=c.object_id WHERE c.status='open' AND c.code='share_termination_evidence_mismatch' AND {predicate} AND ?1 IS NOT NULL)"),params![id],|r|r.get(0)).map_err(db_error("check Share termination finance scope"))?;
    if broken_share {
        return Ok(true);
    }
    let (sql, subject): (&str, Option<&str>) = match scope {
        FinanceScope::User(user) => (
            "SELECT EXISTS(SELECT 1 FROM market_finance_reconciliation_cases c
             WHERE c.status = 'open' AND (
                 (c.code = 'wallet_projection_mismatch' AND c.object_id = ?1)
                 OR (c.code = 'credited_topup_missing_evidence' AND c.object_id IN
                     (SELECT id FROM market_topup_orders WHERE user_id = ?1))
                 OR (c.code = 'wallet_transfer_missing_evidence' AND c.object_id IN
                     (SELECT id FROM market_wallet_transfers
                      WHERE sender_user_id = ?1 OR recipient_user_id = ?1))
                 OR (c.code = 'wallet_transfer_return_missing_evidence' AND c.object_id IN
                     (SELECT r.id FROM market_transfer_returns r JOIN market_wallet_transfers t ON t.id=r.transfer_id WHERE t.sender_user_id=?1 OR t.recipient_user_id=?1))
                 OR (c.code = 'wallet_pending_transfer_mismatch' AND c.object_id IN
                     (SELECT id FROM market_wallet_pending_transfers WHERE sender_user_id = ?1 OR recipient_user_id = ?1))
                 OR (c.code = 'financial_request_proof_invalid' AND c.object_id IN
                     (SELECT id FROM market_financial_request_proofs WHERE user_id=?1))
                 OR (c.code='voucher_card_mismatch' AND c.object_id IN (SELECT v.id FROM market_voucher_cards v JOIN market_voucher_batches b ON b.id=v.batch_id WHERE v.holder=?1 OR v.redeemed_by=?1 OR b.issuer=?1))
                 OR (c.code='voucher_order_mismatch' AND c.object_id IN (SELECT id FROM market_voucher_orders WHERE buyer=?1 OR seller=?1))
                 OR (c.code='voucher_batch_mismatch' AND c.object_id IN (SELECT id FROM market_voucher_batches WHERE issuer=?1))
                 OR (c.code='voucher_export_mismatch' AND c.object_id IN (SELECT id FROM market_voucher_exports WHERE holder=?1))
                 OR (c.code = 'c2c_evidence_mismatch' AND c.object_id IN
                     (SELECT id FROM market_c2c_orders WHERE buyer_id = ?1 OR seller_id = ?1))
                 OR (c.code = 'earning_conversion_missing_evidence' AND c.object_id IN
                     (SELECT v.id FROM market_earning_wallet_conversions v
                      LEFT JOIN market_earning_conversion_allocations a ON a.conversion_id = v.id
                      LEFT JOIN market_provider_earning_lots l ON l.id = a.earning_lot_id
                      WHERE v.user_id = ?1 OR l.provider_user_id = ?1))
                 OR (c.code = 'earning_conversion_allocation_mismatch' AND c.object_id IN
                     (SELECT id FROM market_provider_earning_lots WHERE provider_user_id = ?1))))",
            Some(user),
        ),
        FinanceScope::Provider(provider) => (
            "SELECT EXISTS(SELECT 1 FROM market_finance_reconciliation_cases c
             WHERE c.status = 'open' AND c.code = 'provider_liability_mismatch'
               AND c.object_id = ?1)
             OR EXISTS(SELECT 1 FROM market_finance_reconciliation_cases c
                JOIN market_provider_earning_lots l ON l.id = c.object_id
                WHERE c.status = 'open' AND c.code IN ('commission_evidence_mismatch','earning_conversion_allocation_mismatch') AND l.provider_user_id = ?1)
             OR EXISTS (SELECT 1 FROM market_finance_reconciliation_cases c
                WHERE c.status = 'open' AND c.code = 'earning_conversion_missing_evidence'
                 AND c.object_id IN (SELECT v.id FROM market_earning_wallet_conversions v
                   LEFT JOIN market_earning_conversion_allocations a ON a.conversion_id = v.id
                   LEFT JOIN market_provider_earning_lots l ON l.id = a.earning_lot_id
                   WHERE v.user_id = ?1 OR l.provider_user_id = ?1))",
            Some(provider),
        ),
        FinanceScope::Contract(contract) => (
            "SELECT EXISTS(SELECT 1 FROM market_finance_reconciliation_cases c
             WHERE c.status = 'open' AND c.code = 'period_unfulfilled_mismatch'
               AND c.object_id IN (SELECT id FROM market_platform_periods WHERE contract_id = ?1))
             OR EXISTS(SELECT 1 FROM market_finance_reconciliation_cases c
                JOIN market_provider_earning_lots l ON l.id = c.object_id
                JOIN market_delivery_slices d ON d.id = l.delivery_slice_id
                WHERE c.status = 'open' AND c.code IN ('commission_evidence_mismatch','earning_conversion_allocation_mismatch') AND d.contract_id = ?1)
             OR EXISTS (SELECT 1 FROM market_finance_reconciliation_cases c
                JOIN market_earning_conversion_allocations a ON a.conversion_id = c.object_id
                JOIN market_provider_earning_lots l ON l.id = a.earning_lot_id
                JOIN market_delivery_slices d ON d.id = l.delivery_slice_id
                WHERE c.status = 'open' AND c.code = 'earning_conversion_missing_evidence' AND d.contract_id = ?1)",
            Some(contract),
        ),
        #[cfg(test)]
        FinanceScope::Payouts => (
            "SELECT EXISTS(SELECT 1 FROM market_finance_reconciliation_cases c
             WHERE c.status = 'open' AND c.code = 'paid_payout_missing_evidence'
               AND ?1 IS NULL)",
            None,
        ),
    };
    conn.query_row(sql, params![subject], |row| row.get(0))
        .map_err(db_error("check scoped finance hold"))
}

/// Reject a new financial write when a critical case freezes one of its
/// scopes. Ledger-integrity cases (`journal_unsealed`) freeze all scopes.
pub(crate) fn ensure_finance_scopes_safe_tx(
    conn: &Connection,
    scopes: &[FinanceScope<'_>],
) -> Result<(), AppError> {
    let global: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM market_finance_reconciliation_cases
             WHERE status = 'open' AND code IN ('journal_unsealed', 'wallet_transfer_return_orphan_journal', 'wallet_transfer_orphan_journal', 'commission_orphan_journal', 'earning_conversion_orphan_journal', 'c2c_orphan_journal','voucher_orphan_journal','client_termination_orphan_journal','share_termination_orphan_journal'))",
            [],
            |row| row.get(0),
        )
        .map_err(db_error("check global finance hold"))?;
    let mut blocked = global;
    for scope in scopes {
        if blocked {
            break;
        }
        blocked = scope_blocked_tx(conn, *scope)?;
    }
    if blocked {
        return Err(AppError::Coded {
            status: axum::http::StatusCode::SERVICE_UNAVAILABLE,
            code: FINANCE_HOLD_CODE,
            message: "market finance reconciliation is required".into(),
            details: serde_json::json!({}),
        });
    }
    Ok(())
}

/// Scopes of one platform contract: its buyer, Provider and periods.
pub(crate) fn ensure_contract_finance_safe_tx(
    conn: &Connection,
    contract_id: &str,
) -> Result<(), AppError> {
    let (buyer, provider): (String, String) = conn
        .query_row(
            "SELECT buyer_user_id, provider_user_id FROM market_platform_contracts WHERE id = ?1",
            params![contract_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_error("read contract finance scopes"))?;
    ensure_finance_scopes_safe_tx(
        conn,
        &[
            FinanceScope::User(&buyer),
            FinanceScope::Provider(&provider),
            FinanceScope::Contract(contract_id),
        ],
    )
}

fn critical_case_still_failed_tx(
    conn: &Connection,
    code: &str,
    object_kind: &str,
    object_id: &str,
) -> Result<bool, AppError> {
    match (code, object_kind) {
        (code, _) if code.starts_with("voucher_") => crate::market_vouchers::evidence_broken_tx(conn,code,object_id),
        ("client_termination_evidence_mismatch","client_termination") => Ok(!crate::client_market_termination::evidence_valid_tx(conn,object_id)?),
        ("client_termination_orphan_journal","journal") => conn.query_row("SELECT EXISTS(SELECT 1 FROM market_journal_transactions j
            WHERE j.id=?1 AND j.source_kind IN ('client_termination','client_compensation')
            AND NOT EXISTS(SELECT 1 FROM client_termination_events e WHERE e.journal_id=j.id))",params![object_id],|r|r.get(0))
            .map_err(db_error("recheck Client termination orphan journal")),
        ("share_termination_evidence_mismatch","share_termination") => Ok(!crate::share_market_termination::evidence_valid_tx(conn,object_id)?),
        ("share_termination_orphan_journal","journal") => conn.query_row("SELECT EXISTS(SELECT 1 FROM market_journal_transactions j WHERE id=?1 AND source_kind IN('share_termination','share_compensation') AND NOT EXISTS(SELECT 1 FROM share_termination_events e WHERE e.journal_id=j.id))",params![object_id],|r|r.get(0)).map_err(db_error("recheck Share orphan journal")),
        ("c2c_evidence_mismatch", "c2c_order") => Ok(!crate::market_c2c::evidence_valid_tx(conn, object_id)?),
        ("c2c_orphan_journal", "journal") => crate::market_c2c::orphan_journal_tx(conn, object_id),
        ("earning_conversion_allocation_mismatch", "earning_lot") =>
            Ok(!crate::market_earning_conversions::lot_evidence_valid_tx(conn, object_id)?),
        ("earning_conversion_missing_evidence", "earning_conversion") =>
            conn.query_row("SELECT NOT EXISTS(SELECT 1 FROM market_verified_earning_conversion_evidence WHERE id = ?1)",
                params![object_id], |r| r.get(0)).map_err(db_error("recheck earning conversion evidence")),
        ("earning_conversion_orphan_journal", "journal") =>
            conn.query_row("SELECT NOT EXISTS(SELECT 1 FROM market_earning_wallet_conversions c
                JOIN market_verified_earning_conversion_evidence e ON e.id = c.id WHERE c.journal_id = ?1)",
                params![object_id], |r| r.get(0)).map_err(db_error("recheck orphan earning conversion")),
        ("commission_evidence_mismatch", "earning_lot") => Ok(!crate::market_commission::lot_evidence_valid_tx(conn, object_id)?),
        ("commission_orphan_journal", "journal") => conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM market_journal_transactions j
                WHERE j.id = ?1 AND j.source_kind = 'earning_lot' AND j.action = 'commission'
                  AND NOT EXISTS(SELECT 1 FROM market_commission_splits WHERE allocation_journal_id = j.id))
              OR EXISTS(SELECT 1 FROM market_journal_postings p WHERE p.journal_id = ?1
                AND p.account_kind IN ('platform_commission_pending', 'platform_commission_revenue')
                AND NOT EXISTS(SELECT 1 FROM market_provider_earning_lots l WHERE l.id = p.subject_id))",
            params![object_id], |r| r.get(0)).map_err(db_error("recheck orphan commission journal")),
        // A service-reconcile failure is a transient settlement error, not a
        // money mismatch; there is no invariant to recheck, so it is always
        // resolvable (and the worker pages the Owner separately).
        ("wallet_service_reconcile_failed", "platform_contract") => Ok(false),
        ("wallet_projection_mismatch", "wallet") => {
            Ok(reconcile_wallet_tx(conn, object_id).is_err())
        }
        ("provider_liability_mismatch", "provider") => {
            let summary = provider_summary_tx(conn, object_id)?;
            let (pending, available, held): (i64, i64, i64) = conn
                .query_row(
                    "SELECT
                        COALESCE(SUM(CASE WHEN account_kind = 'provider_pending' THEN signed_units ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN account_kind = 'provider_available' THEN signed_units ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN account_kind = 'provider_held' THEN signed_units ELSE 0 END), 0)
                     FROM market_journal_postings WHERE subject_id = ?1
                       AND account_kind IN ('provider_pending', 'provider_available', 'provider_held')",
                    params![object_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .map_err(db_error("recheck Provider liability"))?;
            Ok(pending != -summary.pending_units
                || available != -summary.available_units
                || held != -summary.withdrawal_held_units)
        }
        ("period_unfulfilled_mismatch", "period") => {
            let projection = conn
                .query_row(
                    "SELECT period.amount_units - period.fulfilled_units - period.refunded_units - period.termination_compensation_units - period.share_quota_units,
                        COALESCE((SELECT SUM(signed_units) FROM market_journal_postings
                                  WHERE account_kind = 'unfulfilled' AND subject_id = period.id), 0)
                     FROM market_platform_periods period WHERE period.id = ?1",
                    params![object_id],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                )
                .optional()
                .map_err(db_error("recheck unfulfilled period"))?;
            Ok(projection.is_none_or(|(remaining, ledger)| ledger != -remaining))
        }
        ("journal_unsealed", "journal") => {
            let state = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM market_journal_seals WHERE journal_id = ?1)
                     FROM market_journal_transactions WHERE id = ?1",
                    params![object_id],
                    |row| row.get::<_, i64>(0),
                )
                .optional()
                .map_err(db_error("recheck journal seal"))?;
            Ok(state != Some(1))
        }
        ("credited_topup_missing_evidence", "topup") => {
            conn.query_row(
                "SELECT NOT EXISTS (SELECT 1 FROM market_completed_topup_evidence WHERE id = ?1)",
                params![object_id], |row| row.get(0),
            ).map_err(db_error("recheck credited top-up"))
        }
        ("wallet_transfer_missing_evidence", "wallet_transfer") => {
            conn.query_row("SELECT NOT EXISTS (SELECT 1 FROM market_verified_wallet_transfer_evidence WHERE id = ?1)",
                params![object_id], |row| row.get(0)).map_err(db_error("recheck wallet transfer"))
        }
        ("wallet_pending_transfer_mismatch", "wallet_transfer") => conn
            .query_row(
                &format!("SELECT EXISTS(SELECT 1 FROM ({PENDING_TRANSFER_MISMATCH_SQL}) WHERE id = ?1)"),
                params![object_id],
                |row| row.get(0),
            )
            .map_err(db_error("recheck pending wallet transfer")),
        ("wallet_transfer_return_missing_evidence","wallet_transfer_return") => conn.query_row("SELECT NOT EXISTS(SELECT 1 FROM market_verified_transfer_return_evidence WHERE id=?1)",params![object_id],|r|r.get(0)).map_err(db_error("recheck transfer return")),
        ("wallet_transfer_return_orphan_journal","journal") => conn.query_row("SELECT NOT EXISTS(SELECT 1 FROM market_transfer_returns r JOIN market_verified_transfer_return_evidence e ON e.id=r.id WHERE r.journal_id=?1)",params![object_id],|r|r.get(0)).map_err(db_error("recheck orphan return")),
        ("financial_request_proof_invalid","financial_request_proof") => {
            let (key,sig,payload):(String,String,String)=conn.query_row("SELECT public_key,signature,canonical FROM market_financial_request_proofs WHERE id=?1",params![object_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(db_error("recheck request signature"))?;
            Ok(crate::market_security::verify_signature(&key,&sig,&payload).is_err())
        }
        ("wallet_transfer_orphan_journal", "journal") => {
            conn.query_row("SELECT NOT EXISTS (SELECT 1 FROM market_wallet_transfers t
                JOIN market_verified_wallet_transfer_evidence e ON e.id = t.id WHERE t.journal_id = ?1)",
                params![object_id], |row| row.get(0)).map_err(db_error("recheck orphan transfer journal"))
        }
        ("paid_payout_missing_evidence", "provider_withdrawal" | "buyer_refund") => {
            let (table, network_join, network_column, journal_kind, held_kind, held_subject) =
                if object_kind == "provider_withdrawal" {
                    (
                        "market_payout_requests",
                        "JOIN market_payout_destinations destination ON destination.id = payout.destination_id",
                        "destination.network",
                        "payout",
                        "provider_held",
                        "payout.provider_user_id",
                    )
                } else {
                    (
                        "market_buyer_refund_requests",
                        "",
                        "payout.network",
                        "buyer_refund",
                        "buyer_refund_held",
                        "payout.id",
                    )
                };
            let sql = format!(
                "SELECT payout.status, payout.external_reference,
                        payout.amount_units / ?2, {network_column},
                        receipt.external_reference, receipt.amount_minor, receipt.network,
                        paid_journal.id, paid_seal.journal_id, payout.amount_units,
                        (SELECT COALESCE(SUM(posting.signed_units), 0)
                           FROM market_journal_postings posting
                          WHERE posting.journal_id = paid_journal.id
                            AND posting.account_kind = '{held_kind}'
                            AND posting.subject_id = {held_subject}),
                        (SELECT COALESCE(SUM(posting.signed_units), 0)
                           FROM market_journal_postings posting
                          WHERE posting.journal_id = paid_journal.id
                            AND posting.account_kind = 'owner_clearing'
                            AND posting.subject_id = 'owner')
                 FROM {table} payout {network_join}
                 LEFT JOIN market_external_payout_receipts receipt
                   ON receipt.object_kind = ?3 AND receipt.object_id = payout.id
                 LEFT JOIN market_journal_transactions paid_journal
                   ON paid_journal.source_kind = '{journal_kind}'
                  AND paid_journal.source_id = payout.id AND paid_journal.action = 'paid'
                 LEFT JOIN market_journal_seals paid_seal
                   ON paid_seal.journal_id = paid_journal.id
                 WHERE payout.id = ?1"
            );
            let state = conn
                .query_row(
                    &sql,
                    params![
                        object_id,
                        crate::market_common::MONEY_UNITS_PER_MINOR,
                        object_kind
                    ],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, Option<String>>(1)?,
                            row.get::<_, i64>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, Option<String>>(4)?,
                            row.get::<_, Option<i64>>(5)?,
                            row.get::<_, Option<String>>(6)?,
                            row.get::<_, Option<String>>(7)?,
                            row.get::<_, Option<String>>(8)?,
                            row.get::<_, i64>(9)?,
                            row.get::<_, i64>(10)?,
                            row.get::<_, i64>(11)?,
                        ))
                    },
                )
                .optional()
                .map_err(db_error("recheck external payout receipt"))?;
            Ok(state.is_none_or(
                |(
                    status,
                    reference,
                    amount,
                    network,
                    receipt_ref,
                    receipt_amount,
                    receipt_network,
                    journal,
                    seal,
                    amount_units,
                    held_posting,
                    clearing_posting,
                )| {
                    status != "paid"
                        || reference != receipt_ref
                        || receipt_amount != Some(amount)
                        || receipt_network.as_deref() != Some(network.as_str())
                        || journal.is_none()
                        || seal.is_none()
                        || held_posting != amount_units
                        || clearing_posting != -amount_units
                },
            ))
        }
        _ => Err(AppError::Conflict(
            "reconciliation case identity is not recognized".into(),
        )),
    }
}

/// Resolution is an audited acknowledgement, never an accounting entry. A
/// critical case can close only after its exact invariant is independently
/// rechecked against immutable evidence and current projections.
pub(crate) fn resolve_case_tx(
    conn: &Connection,
    case_id: &str,
    actor: &str,
    reason: &str,
    now: &str,
) -> Result<(), AppError> {
    if actor.is_empty()
        || !(3..=64).contains(&reason.len())
        || !reason
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err(AppError::BadRequest(
            "a short audit reason code is required".into(),
        ));
    }
    let (code, kind, object_id, status): (String, String, String, String) = conn
        .query_row(
            "SELECT code, object_kind, object_id, status
             FROM market_finance_reconciliation_cases WHERE id = ?1",
            params![case_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(db_error("read market finance case for resolution"))?;
    if status != "open" {
        return Err(AppError::Conflict(
            "market finance case is already resolved".into(),
        ));
    }
    if CRITICAL_CODES.contains(&code.as_str())
        && critical_case_still_failed_tx(conn, &code, &kind, &object_id)?
    {
        return Err(AppError::Conflict(
            "market finance mismatch is still present".into(),
        ));
    }
    let changed = conn
        .execute(
            "UPDATE market_finance_reconciliation_cases
             SET status = 'resolved', resolved_at = ?2 WHERE id = ?1 AND status = 'open'",
            params![case_id, now],
        )
        .map_err(db_error("resolve market finance case"))?;
    if changed != 1 {
        return Err(AppError::Conflict("market finance case changed".into()));
    }
    if code == "wallet_service_reconcile_failed" && kind == "platform_contract" {
        // Resolution mirrors the signal raised when the case was opened. The
        // identical fingerprint turns the alert into a single resolved event.
        crate::market_notifications::owner_signal_tx(
            conn,
            "wallet_contract_reconcile_failed",
            "platform_contract",
            &object_id,
            serde_json::json!({
                "summary": format!("rental contract {object_id} review case resolved"),
                "contractId": object_id,
                "caseId": case_id,
            }),
            now,
            true,
        )?;
    }
    conn.execute(
        "INSERT INTO market_finance_audit_events
            (id, actor_user_id, action, object_kind, object_id, reason_code, created_at)
         VALUES (?1, ?2, 'reconciliation_case_resolved', 'finance_case', ?3, ?4, ?5)",
        params![Uuid::new_v4().to_string(), actor, case_id, reason, now],
    )
    .map_err(db_error("audit market finance case resolution"))?;
    // A case that froze contract earnings releases exactly the holds it
    // placed. Holds from other causes on the same lots remain.
    if kind == "platform_contract"
        && let Some(hold_kind) = crate::market_finance::hold_kind_for_case(&code)
    {
        crate::market_finance::release_earning_holds_tx(
            conn, hold_kind, &object_id, actor, reason, now,
        )?;
    }
    if code == "earning_unlock_failed" && kind == "earning_lot" {
        crate::market_finance::release_earning_holds_tx(
            conn, "manual", &object_id, actor, reason, now,
        )?;
    }
    if code == "earning_hold_legacy" && kind == "provider" {
        crate::market_finance::release_earning_holds_tx(
            conn,
            "legacy_unknown",
            &object_id,
            actor,
            reason,
            now,
        )?;
    }
    Ok(())
}

/// Durable keyset pagination over findings, with wraparound. Persistent bad
/// rows in the first page cannot hide a later finding from an audit run.
pub(crate) fn fair_ids_tx(
    conn: &Connection,
    name: &str,
    sql: &str,
    values: Vec<crate::db::types::Value>,
    time: &str,
) -> Result<Vec<String>, AppError> {
    let cursor: String = conn
        .query_row(
            "SELECT last_id FROM market_financial_audit_cursors WHERE name=?1",
            params![name],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_error("read audit cursor"))?
        .unwrap_or_default();
    let base = sql.trim().trim_end_matches("LIMIT 100").trim();
    let query = format!(
        "WITH candidates(id) AS ({base}) SELECT DISTINCT id FROM candidates WHERE id>?{} ORDER BY id LIMIT 100",
        values.len() + 1
    );
    let read = |after: &str| -> Result<Vec<String>, AppError> {
        let mut args = values.clone();
        args.push(crate::db::types::Value::Text(after.into()));
        let mut q = conn
            .prepare(&query)
            .map_err(db_error("prepare fair finance audit"))?;
        q.query_map(args, |r| r.get(0))
            .map_err(db_error("query fair finance audit"))?
            .collect::<crate::db::Result<Vec<_>>>()
            .map_err(db_error("read fair finance audit"))
    };
    let mut ids = read(&cursor)?;
    if ids.is_empty() && !cursor.is_empty() {
        ids = read("")?;
    }
    conn.execute("INSERT INTO market_financial_audit_cursors(name,last_id,updated_at) VALUES(?1,?2,?3) ON CONFLICT(name) DO UPDATE SET last_id=excluded.last_id,updated_at=excluded.updated_at",params![name,ids.last().map(String::as_str).unwrap_or(""),time]).map_err(db_error("advance finance audit cursor"))?;
    Ok(ids)
}

pub(crate) fn audit_finance_tx(conn: &Connection, now: &str) -> Result<usize, AppError> {
    let mut opened = crate::market_c2c::audit_tx_cases(conn, now)?
        + crate::market_vouchers::audit_tx(conn, now)?;
    let cursor: String = conn
        .query_row(
            "SELECT share_termination_audit_cursor FROM market_finance_control WHERE id=1",
            [],
            |r| r.get(0),
        )
        .map_err(db_error("read Share audit cursor"))?;
    let ids = {
        let mut q = conn
            .prepare("SELECT id FROM share_market_terminations WHERE id>?1 ORDER BY id LIMIT 100")
            .map_err(db_error("scan Share audit"))?;
        q.query_map(params![cursor], |r| r.get::<_, String>(0))
            .map_err(db_error("query Share audit"))?
            .collect::<crate::db::Result<Vec<_>>>()
            .map_err(db_error("read Share audit"))?
    };
    for id in &ids {
        if !crate::share_market_termination::evidence_valid_tx(conn, id).unwrap_or(false) {
            opened += case_tx(
                conn,
                "share_termination_evidence_mismatch",
                "share_termination",
                id,
                now,
            )?;
        }
    }
    conn.execute(
        "UPDATE market_finance_control SET share_termination_audit_cursor=?1 WHERE id=1",
        params![ids.last().map(String::as_str).unwrap_or("")],
    )
    .map_err(db_error("advance Share audit cursor"))?;
    let ids = fair_ids_tx(
        conn,
        "share_orphan_journals",
        "SELECT id FROM market_journal_transactions j WHERE source_kind IN('share_termination','share_compensation') AND NOT EXISTS(SELECT 1 FROM share_termination_events e WHERE e.journal_id=j.id)",
        vec![],
        now,
    )?;
    for id in ids {
        opened += case_tx(
            conn,
            "share_termination_orphan_journal",
            "journal",
            &id,
            now,
        )?;
    }
    let termination_ids = {
        let mut s = conn
            .prepare("SELECT id FROM client_market_terminations")
            .map_err(db_error("prepare Client termination audit"))?;
        s.query_map([], |r| r.get::<_, String>(0))
            .map_err(db_error("query Client termination audit"))?
            .collect::<crate::db::Result<Vec<_>>>()
            .map_err(db_error("read Client termination audit"))?
    };
    for id in termination_ids {
        if !crate::client_market_termination::evidence_valid_tx(conn, &id)? {
            opened += case_tx(
                conn,
                "client_termination_evidence_mismatch",
                "client_termination",
                &id,
                now,
            )?;
        }
    }
    let orphan_ids = fair_ids_tx(
        conn,
        "client_orphan_journals",
        "SELECT id FROM market_journal_transactions j WHERE source_kind IN('client_termination','client_compensation') AND NOT EXISTS(SELECT 1 FROM client_termination_events e WHERE e.journal_id=j.id)",
        vec![],
        now,
    )?;
    for id in orphan_ids {
        opened += case_tx(
            conn,
            "client_termination_orphan_journal",
            "journal",
            &id,
            now,
        )?;
    }
    let unsealed = fair_ids_tx(
        conn,
        "unsealed_journals",
        "SELECT j.id FROM market_journal_transactions j LEFT JOIN market_journal_seals s ON s.journal_id=j.id WHERE s.journal_id IS NULL",
        vec![],
        now,
    )?;
    for id in unsealed {
        opened += case_tx(conn, "journal_unsealed", "journal", &id, now)?;
    }

    let mut statement = conn
        .prepare(
            "SELECT user_id FROM market_wallet_accounts
         UNION SELECT subject_id FROM market_journal_postings
           WHERE account_kind IN ('wallet_available', 'wallet_held')
         UNION SELECT user_id FROM market_wallet_holds",
        )
        .map_err(db_error("prepare wallet projection audit"))?;
    let users = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(db_error("query wallet projection audit"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error("read wallet projection audit"))?;
    for user in users {
        if reconcile_wallet_tx(conn, &user).is_err() {
            opened += case_tx(conn, "wallet_projection_mismatch", "wallet", &user, now)?;
        }
    }

    let mut statement = conn
        .prepare(
            "SELECT provider_user_id FROM market_provider_earning_lots
         UNION SELECT provider_user_id FROM client_termination_compensations
         UNION SELECT provider_user_id FROM share_termination_income
         UNION SELECT subject_id FROM market_journal_postings
           WHERE account_kind IN ('provider_pending', 'provider_available', 'provider_held')",
        )
        .map_err(db_error("prepare Provider liability audit"))?;
    let providers = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(db_error("query Provider liability audit"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error("read Provider liability audit"))?;
    for provider in providers {
        let projection = provider_summary_tx(conn, &provider);
        let ledger: Result<(i64, i64, i64), AppError> = conn.query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN account_kind = 'provider_pending' THEN signed_units ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN account_kind = 'provider_available' THEN signed_units ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN account_kind = 'provider_held' THEN signed_units ELSE 0 END), 0)
             FROM market_journal_postings WHERE subject_id = ?1
               AND account_kind IN ('provider_pending', 'provider_available', 'provider_held')",
            params![provider], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).map_err(db_error("read Provider liability journal"));
        let matches = match (projection, ledger) {
            (Ok(projection), Ok((pending, available, held))) => {
                pending == -projection.pending_units
                    && available == -projection.available_units
                    && held == -projection.withdrawal_held_units
            }
            _ => false,
        };
        if !matches {
            opened += case_tx(
                conn,
                "provider_liability_mismatch",
                "provider",
                &provider,
                now,
            )?;
        }
    }

    let mismatched_periods=fair_ids_tx(conn,"unfulfilled","SELECT period.id FROM market_platform_periods period
         LEFT JOIN market_journal_postings posting
           ON posting.account_kind = 'unfulfilled' AND posting.subject_id = period.id
         GROUP BY period.id
         HAVING COALESCE(SUM(posting.signed_units), 0)
             != -(period.amount_units - period.fulfilled_units - period.refunded_units - period.termination_compensation_units - period.share_quota_units)
         LIMIT 100",vec![],now)?;
    for id in mismatched_periods {
        opened += case_tx(conn, "period_unfulfilled_mismatch", "period", &id, now)?;
    }

    let mismatched_topups = fair_ids_tx(
        conn,
        "credited_topups",
        "SELECT topup.id FROM market_topup_orders topup
         WHERE topup.status = 'credited'
           AND NOT EXISTS (SELECT 1 FROM market_completed_topup_evidence e WHERE e.id = topup.id)
         LIMIT 100",
        vec![],
        now,
    )?;
    for id in mismatched_topups {
        opened += case_tx(conn, "credited_topup_missing_evidence", "topup", &id, now)?;
    }

    let cursor: String = conn
        .query_row(
            "SELECT last_lot_id FROM market_commission_audit_cursor WHERE id = 1",
            [],
            |r| r.get(0),
        )
        .map_err(db_error("read commission audit cursor"))?;
    let mut lots = {
        let mut stmt = conn
            .prepare(
                "SELECT id FROM market_provider_earning_lots WHERE id > ?1 ORDER BY id LIMIT 200",
            )
            .map_err(db_error("prepare commission evidence audit"))?;
        stmt.query_map(params![cursor], |r| r.get::<_, String>(0))
            .map_err(db_error("query commission evidence audit"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read commission evidence audit"))?
    };
    if lots.is_empty() && !cursor.is_empty() {
        let mut stmt = conn
            .prepare("SELECT id FROM market_provider_earning_lots ORDER BY id LIMIT 200")
            .map_err(db_error("restart commission audit"))?;
        lots = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(db_error("query restarted commission audit"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error("read restarted commission audit"))?;
    }
    let mut conversion_evidence = crate::market_earning_conversions::EvidenceBatch::default();
    for lot in &lots {
        if !crate::market_commission::lot_evidence_valid_tx(conn, lot)? {
            opened += case_tx(
                conn,
                "commission_evidence_mismatch",
                "earning_lot",
                lot,
                now,
            )?;
        }
        if !conversion_evidence.lot_valid_tx(conn, lot)? {
            opened += case_tx(
                conn,
                "earning_conversion_allocation_mismatch",
                "earning_lot",
                lot,
                now,
            )?;
        }
    }
    conn.execute(
        "UPDATE market_commission_audit_cursor SET last_lot_id = ?1 WHERE id = 1",
        params![lots.last().map(String::as_str).unwrap_or("")],
    )
    .map_err(db_error("advance commission audit cursor"))?;
    // A persistent cursor ensures old and high-volume conversion records are
    // checked eventually without rescanning the whole history on every pass.
    let cursor: String = conn
        .query_row(
            "SELECT earning_conversion_audit_cursor FROM market_finance_control WHERE id = 1",
            [],
            |r| r.get(0),
        )
        .map_err(db_error("read conversion audit cursor"))?;
    let read_batch = |after: &str| -> Result<Vec<String>, AppError> {
        let mut stmt = conn.prepare("SELECT id FROM market_earning_wallet_conversions WHERE id > ?1 ORDER BY id LIMIT 200")
            .map_err(db_error("prepare conversion evidence audit"))?;
        stmt.query_map(params![after], |r| r.get(0))
            .map_err(db_error("query conversion evidence audit"))?
            .collect::<crate::db::Result<Vec<_>>>()
            .map_err(db_error("read conversion evidence audit"))
    };
    let mut conversions = read_batch(&cursor)?;
    if conversions.is_empty() && !cursor.is_empty() {
        conversions = read_batch("")?;
    }
    for id in &conversions {
        let valid: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM market_verified_earning_conversion_evidence WHERE id = ?1)",params![id],|r| r.get(0))
            .map_err(db_error("verify conversion evidence"))?;
        if !valid {
            opened += case_tx(
                conn,
                "earning_conversion_missing_evidence",
                "earning_conversion",
                id,
                now,
            )?;
        }
    }
    conn.execute(
        "UPDATE market_finance_control SET earning_conversion_audit_cursor = ?1 WHERE id = 1",
        params![conversions.last().map(String::as_str).unwrap_or("")],
    )
    .map_err(db_error("advance conversion audit cursor"))?;
    for (sql, code, kind) in [
        ("SELECT id FROM market_journal_transactions j WHERE source_kind = 'earning_conversion'
             AND NOT EXISTS(SELECT 1 FROM market_earning_wallet_conversions c WHERE c.journal_id = j.id) LIMIT 100",
            "earning_conversion_orphan_journal", "journal"),
        ("SELECT id FROM market_journal_transactions j WHERE source_kind = 'earning_lot' AND action = 'commission'
              AND NOT EXISTS(SELECT 1 FROM market_commission_splits s WHERE s.allocation_journal_id = j.id)
            UNION SELECT p.journal_id FROM market_journal_postings p
              WHERE p.account_kind IN ('platform_commission_pending', 'platform_commission_revenue')
                AND NOT EXISTS(SELECT 1 FROM market_provider_earning_lots l WHERE l.id = p.subject_id) LIMIT 100",
            "commission_orphan_journal", "journal"),
        ("SELECT id FROM market_wallet_transfers t WHERE NOT EXISTS
            (SELECT 1 FROM market_verified_wallet_transfer_evidence e WHERE e.id = t.id) LIMIT 100",
            "wallet_transfer_missing_evidence", "wallet_transfer"),
        ("SELECT id FROM market_journal_transactions j WHERE source_kind = 'wallet_transfer'
            AND NOT EXISTS (SELECT 1 FROM market_wallet_transfers t WHERE t.journal_id = j.id) LIMIT 100",
            "wallet_transfer_orphan_journal", "journal"),
        (PENDING_TRANSFER_MISMATCH_LIMITED, "wallet_pending_transfer_mismatch", "wallet_transfer"),
    ] {
        let ids=fair_ids_tx(conn,code,sql,vec![],now)?;
        for id in ids { opened += case_tx(conn, code, kind, &id, now)?; }
    }

    for (table, kind, network_join, expected_network, journal_kind, held_kind, held_subject) in [
        (
            "market_payout_requests",
            "provider_withdrawal",
            "JOIN market_payout_destinations destination ON destination.id = payout.destination_id",
            "destination.network",
            "payout",
            "provider_held",
            "payout.provider_user_id",
        ),
        (
            "market_buyer_refund_requests",
            "buyer_refund",
            "",
            "payout.network",
            "buyer_refund",
            "buyer_refund_held",
            "payout.id",
        ),
    ] {
        let sql = format!(
            "SELECT payout.id FROM {table} payout
             {network_join}
             LEFT JOIN market_external_payout_receipts receipt
               ON receipt.object_kind = ?1 AND receipt.object_id = payout.id
             LEFT JOIN market_journal_transactions paid_journal
               ON paid_journal.source_kind = '{journal_kind}'
              AND paid_journal.source_id = payout.id AND paid_journal.action = 'paid'
             LEFT JOIN market_journal_seals paid_seal
               ON paid_seal.journal_id = paid_journal.id
             WHERE payout.status = 'paid'
               AND (receipt.id IS NULL OR receipt.external_reference IS NOT payout.external_reference
                    OR receipt.amount_minor != payout.amount_units / ?2
                    OR receipt.network != {expected_network}
                    OR paid_journal.id IS NULL OR paid_seal.journal_id IS NULL
                    OR (SELECT COALESCE(SUM(posting.signed_units), 0)
                          FROM market_journal_postings posting
                         WHERE posting.journal_id = paid_journal.id
                           AND posting.account_kind = '{held_kind}'
                           AND posting.subject_id = {held_subject}) != payout.amount_units
                    OR (SELECT COALESCE(SUM(posting.signed_units), 0)
                          FROM market_journal_postings posting
                         WHERE posting.journal_id = paid_journal.id
                           AND posting.account_kind = 'owner_clearing'
                           AND posting.subject_id = 'owner') != -payout.amount_units)
             LIMIT 100"
        );
        let mismatched = fair_ids_tx(
            conn,
            &format!("paid_payout:{kind}"),
            &sql,
            vec![
                crate::db::types::Value::Text(kind.into()),
                crate::db::types::Value::Integer(crate::market_common::MONEY_UNITS_PER_MINOR),
            ],
            now,
        )?;
        for id in mismatched {
            opened += case_tx(conn, "paid_payout_missing_evidence", kind, &id, now)?;
        }
    }
    for (sql, code, kind) in [
        (
            "SELECT r.id FROM market_transfer_returns r WHERE r.status='approved' AND NOT EXISTS(SELECT 1 FROM market_verified_transfer_return_evidence e WHERE e.id=r.id)",
            "wallet_transfer_return_missing_evidence",
            "wallet_transfer_return",
        ),
        (
            "SELECT j.id FROM market_journal_transactions j WHERE j.source_kind='wallet_transfer_return' AND NOT EXISTS(SELECT 1 FROM market_transfer_returns r WHERE r.journal_id=j.id)",
            "wallet_transfer_return_orphan_journal",
            "journal",
        ),
    ] {
        for id in fair_ids_tx(conn, code, sql, vec![], now)? {
            opened += case_tx(conn, code, kind, &id, now)?;
        }
    }
    for id in fair_ids_tx(
        conn,
        "financial_proof_signatures",
        "SELECT id FROM market_financial_request_proofs",
        vec![],
        now,
    )? {
        let (key,signature,canonical):(String,String,String)=conn.query_row("SELECT public_key,signature,canonical FROM market_financial_request_proofs WHERE id=?1",params![id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(db_error("read financial proof audit"))?;
        if crate::market_security::verify_signature(&key, &signature, &canonical).is_err() {
            opened += case_tx(
                conn,
                "financial_request_proof_invalid",
                "financial_request_proof",
                &id,
                now,
            )?;
        }
    }
    Ok(opened)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::TransactionBehavior;
    use crate::market_wallet::{
        Posting, capture_hold_tx, credit_verified_topup_tx, post_journal_tx, reserve_wallet_tx,
    };

    #[test]
    fn financial_audit_cursor_reaches_findings_beyond_a_persistent_first_page() {
        let c = crate::test_support::database().unwrap();
        for n in 0..155 {
            c.execute("INSERT INTO market_journal_transactions(id,source_kind,source_id,action,asset_code,fingerprint,created_at) VALUES(?1,'audit_test',?1,'bad','USD','f','2026-11-17T00:00:00Z')",params![format!("fair-{n:04}")]).unwrap();
        }
        audit_finance_tx(&c, "2026-11-17T00:00:01Z").unwrap();
        assert_eq!(c.query_row("SELECT COUNT(*) FROM market_finance_reconciliation_cases WHERE code='journal_unsealed'",[],|r|r.get::<_,i64>(0)).unwrap(),100);
        audit_finance_tx(&c, "2026-11-17T00:00:02Z").unwrap();
        assert_eq!(c.query_row("SELECT COUNT(*) FROM market_finance_reconciliation_cases WHERE code='journal_unsealed'",[],|r|r.get::<_,i64>(0)).unwrap(),155);
        audit_finance_tx(&c, "2026-11-17T00:00:03Z").unwrap();
        assert_eq!(c.query_row("SELECT COUNT(*) FROM market_finance_reconciliation_cases WHERE code='journal_unsealed'",[],|r|r.get::<_,i64>(0)).unwrap(),155);
    }

    #[test]
    fn resolving_a_service_reconcile_case_clears_the_owner_alert() {
        let conn = crate::test_support::database().unwrap();
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let at = "2026-01-01T00:00:00+00:00";
        case_tx(
            &tx,
            "wallet_service_reconcile_failed",
            "platform_contract",
            "c",
            at,
        )
        .unwrap();
        let case_id: String = tx
            .query_row(
                "SELECT id FROM market_finance_reconciliation_cases
                 WHERE code = 'wallet_service_reconcile_failed'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        resolve_case_tx(&tx, &case_id, "owner", "cursor_repaired", at).unwrap();
        assert_eq!(
            tx.query_row(
                "SELECT status FROM market_finance_reconciliation_cases WHERE id = ?1",
                params![case_id],
                |row| row.get::<_, String>(0),
            )
            .unwrap(),
            "resolved"
        );
        let resolved: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM operator_alert_signal_outbox
                 WHERE kind = 'market_wallet_contract_reconcile_failed'
                   AND transition = 'resolved'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(resolved, 1, "closing the case clears the Owner alert");
        tx.commit().unwrap();
    }

    #[test]
    fn internal_audit_finds_projection_drift_and_blocks_new_money() {
        let conn = crate::test_support::database().unwrap();
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let at = "2026-01-01T00:00:00+00:00";
        credit_verified_topup_tx(&tx, "buyer", "topup", 100, "receipt", at).unwrap();
        assert_eq!(audit_finance_tx(&tx, at).unwrap(), 0);
        tx.execute(
            "UPDATE market_wallet_accounts SET posted_units = posted_units - 1 WHERE user_id = 'buyer'",
            [],
        ).unwrap();
        assert_eq!(audit_finance_tx(&tx, at).unwrap(), 1);
        assert_eq!(critical_case_count_tx(&tx).unwrap(), 1);
        let buyer = [FinanceScope::User("buyer")];
        assert!(is_finance_hold(
            &ensure_finance_scopes_safe_tx(&tx, &buyer).unwrap_err()
        ));
        // The hold is scoped: another buyer and an unrelated Provider proceed.
        ensure_finance_scopes_safe_tx(&tx, &[FinanceScope::User("other")]).unwrap();
        ensure_finance_scopes_safe_tx(&tx, &[FinanceScope::Provider("provider")]).unwrap();
        let case_id: String = tx
            .query_row(
                "SELECT id FROM market_finance_reconciliation_cases
                 WHERE code = 'wallet_projection_mismatch' AND object_id = 'buyer'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(resolve_case_tx(&tx, &case_id, "owner", "projection_checked", at).is_err());
        tx.execute(
            "UPDATE market_wallet_accounts SET posted_units = posted_units + 1 WHERE user_id = 'buyer'",
            [],
        )
        .unwrap();
        resolve_case_tx(&tx, &case_id, "owner", "projection_checked", at).unwrap();
        assert_eq!(critical_case_count_tx(&tx).unwrap(), 0);
        ensure_finance_scopes_safe_tx(&tx, &buyer).unwrap();
        assert!(resolve_case_tx(&tx, &case_id, "owner", "projection_checked", at).is_err());
        tx.commit().unwrap();
    }

    #[test]
    fn broken_journal_seal_still_freezes_every_scope() {
        let conn = crate::test_support::database().unwrap();
        case_tx(&conn, "journal_unsealed", "journal", "j1", "2026-01-01").unwrap();
        for scope in [
            FinanceScope::User("u"),
            FinanceScope::Provider("p"),
            FinanceScope::Contract("c"),
            FinanceScope::Payouts,
        ] {
            assert!(ensure_finance_scopes_safe_tx(&conn, &[scope]).is_err());
        }
        case_tx(
            &conn,
            "paid_payout_missing_evidence",
            "buyer_refund",
            "r1",
            "2026-01-01",
        )
        .unwrap();
        conn.execute(
            "UPDATE market_finance_reconciliation_cases SET status = 'resolved'
             WHERE code = 'journal_unsealed'",
            [],
        )
        .unwrap();
        ensure_finance_scopes_safe_tx(&conn, &[FinanceScope::User("u")]).unwrap();
        assert!(ensure_finance_scopes_safe_tx(&conn, &[FinanceScope::Payouts]).is_err());
    }

    #[test]
    fn payout_receipt_case_requires_matching_reference_amount_and_network() {
        let conn = crate::test_support::database().unwrap();
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let at = "2026-01-01T00:00:00+00:00";
        credit_verified_topup_tx(&tx, "buyer", "topup", 100, "receipt", at).unwrap();
        let hold_id = reserve_wallet_tx(
            &tx,
            "buyer",
            "buyer_refund",
            "refund",
            "requested",
            8_640_000,
            None,
            at,
        )
        .unwrap();
        tx.execute(
            "INSERT INTO market_buyer_refund_requests
                (id, user_id, hold_id, idempotency_key, request_fingerprint,
                 amount_units, asset_code, network, address, status, external_reference,
                 created_at, updated_at)
             VALUES ('refund', 'buyer', ?1, 'idem', 'fp', 8640000,
                     'USDT', 'TRON', 'address', 'paid', 'transfer', ?2, ?2)",
            params![hold_id, at],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO market_external_payout_receipts
                (id, network, external_reference, object_kind, object_id,
                 amount_minor, recorded_at)
             VALUES ('receipt', 'ETHEREUM', 'transfer', 'buyer_refund', 'refund', 100, ?1)",
            params![at],
        )
        .unwrap();
        assert_eq!(audit_finance_tx(&tx, at).unwrap(), 1);
        let case_id: String = tx
            .query_row(
                "SELECT id FROM market_finance_reconciliation_cases WHERE object_id = 'refund'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(resolve_case_tx(&tx, &case_id, "owner", "receipt_checked", at).is_err());
        tx.execute(
            "UPDATE market_external_payout_receipts SET network = 'TRON' WHERE id = 'receipt'",
            [],
        )
        .unwrap();
        assert!(resolve_case_tx(&tx, &case_id, "owner", "receipt_checked", at).is_err());
        capture_hold_tx(
            &tx,
            &hold_id,
            8_640_000,
            "buyer_refund_held",
            "refund",
            "buyer_refund",
            "refund",
            at,
        )
        .unwrap();
        post_journal_tx(
            &tx,
            "buyer_refund",
            "refund",
            "paid",
            "buyer:8640000:transfer",
            &[
                Posting {
                    kind: "buyer_refund_held",
                    subject_id: "refund",
                    signed_units: 8_640_000,
                },
                Posting {
                    kind: "owner_clearing",
                    subject_id: "owner",
                    signed_units: -8_640_000,
                },
            ],
            at,
        )
        .unwrap();
        resolve_case_tx(&tx, &case_id, "owner", "receipt_checked", at).unwrap();
    }
}
