use super::*;

// Batches are bounded; keyset cursors rotate across good as well as broken
// evidence, so one persistent finding cannot starve subsequent cards.
pub(super) fn card_broken(c: &Connection, card: &str) -> Result<bool, AppError> {
    c.query_row("WITH deliveries AS (
          SELECT o.seller,o.buyer,e.id,LAG(o.buyer) OVER (ORDER BY e.id) AS previous
          FROM market_voucher_order_items i JOIN market_voucher_orders o ON o.id=i.order_id
          LEFT JOIN market_voucher_events e ON e.object_kind='order' AND e.object_id=o.id AND e.action='delivered'
          WHERE i.card_id=?1 AND o.state='delivered')
        SELECT NOT EXISTS(
        SELECT 1 FROM market_voucher_cards v JOIN market_voucher_batches b ON b.id=v.batch_id
        JOIN market_journal_transactions j ON j.id=v.issued_journal AND j.source_kind='voucher' AND j.source_id=v.id AND j.action='issue'
        JOIN market_journal_seals s ON s.journal_id=j.id AND s.posting_count=2
        WHERE v.id=?1 AND b.face_minor=v.face_minor
        AND EXISTS(SELECT 1 FROM market_voucher_events e JOIN market_financial_request_proofs p ON p.id=e.proof_id AND p.user_id=e.actor WHERE e.object_kind='batch' AND e.object_id=b.id AND e.action='issue' AND e.actor=b.issuer)
        AND NOT EXISTS(SELECT 1 FROM deliveries WHERE id IS NULL OR seller!=COALESCE(previous,b.issuer))
        AND COALESCE((SELECT buyer FROM deliveries ORDER BY id DESC LIMIT 1),b.issuer)=
            COALESCE(v.holder,(SELECT x.holder FROM market_voucher_exports x WHERE x.id=v.export_id),v.redeemed_from,v.redeemed_by)
        AND (v.state!='redeemed' OR EXISTS(SELECT 1 FROM market_voucher_events e JOIN market_financial_request_proofs p ON p.id=e.proof_id AND p.user_id=v.redeemed_by WHERE e.object_kind='card' AND e.object_id=v.id AND e.action='redeem' AND e.actor=v.redeemed_by AND e.created_at=v.redeemed_at))
        AND EXISTS(SELECT 1 FROM market_journal_postings p WHERE p.journal_id=j.id AND p.account_kind='wallet_available' AND p.subject_id=b.issuer AND p.signed_units=v.face_minor*?2)
        AND EXISTS(SELECT 1 FROM market_journal_postings p WHERE p.journal_id=j.id AND p.account_kind='voucher_outstanding' AND p.subject_id=v.id AND p.signed_units=-v.face_minor*?2)
        AND (SELECT COALESCE(SUM(signed_units),0) FROM market_journal_postings WHERE account_kind='voucher_outstanding' AND subject_id=v.id)=CASE WHEN v.state='redeemed' THEN 0 ELSE -v.face_minor*?2 END
        AND (v.state!='redeemed' OR EXISTS(SELECT 1 FROM market_journal_transactions j2 JOIN market_journal_seals s2 ON s2.journal_id=j2.id AND s2.posting_count=2
          JOIN market_journal_postings p ON p.journal_id=j2.id AND p.account_kind='wallet_available' AND p.subject_id=v.redeemed_by AND p.signed_units=-v.face_minor*?2
          JOIN market_journal_postings l ON l.journal_id=j2.id AND l.account_kind='voucher_outstanding' AND l.subject_id=v.id AND l.signed_units=v.face_minor*?2
          WHERE j2.id=v.redeemed_journal AND j2.source_kind='voucher' AND j2.source_id=v.id AND j2.action='redeem'))
        AND (v.listing_id IS NULL OR EXISTS(SELECT 1 FROM market_voucher_listings l WHERE l.id=v.listing_id AND l.seller=v.holder AND l.face_minor=v.face_minor AND (l.active OR v.state='locked')))
        AND (v.order_id IS NULL OR EXISTS(SELECT 1 FROM market_voucher_order_items i JOIN market_voucher_orders o ON o.id=i.order_id WHERE i.card_id=v.id AND o.id=v.order_id AND o.listing_id=v.listing_id AND o.state IN('awaiting_payment','paid','disputed')))
        AND (v.export_id IS NULL OR EXISTS(SELECT 1 FROM market_voucher_exports x WHERE x.id=v.export_id AND EXISTS(SELECT 1 FROM market_voucher_export_items i WHERE i.export_id=x.id AND i.card_id=v.id) AND ((v.state='draft' AND x.state='draft' AND x.holder=v.holder) OR (v.state IN('exported','redeemed') AND x.state='active'))))
        )",params![card,crate::market_common::MONEY_UNITS_PER_MINOR],|r|r.get(0)).storage()
}
pub(super) fn order_broken(c: &Connection, id: &str) -> Result<bool, AppError> {
    c.query_row("SELECT NOT EXISTS(SELECT 1 FROM market_voucher_orders o WHERE o.id=?1
        AND o.quantity=(SELECT COUNT(*) FROM market_voucher_order_items i JOIN market_voucher_cards v ON v.id=i.card_id AND v.face_minor=o.face_minor WHERE i.order_id=o.id)
        AND CASE WHEN o.state IN('awaiting_payment','paid','disputed') THEN
            o.quantity=(SELECT COUNT(*) FROM market_voucher_cards v JOIN market_voucher_order_items i ON i.card_id=v.id AND i.order_id=o.id WHERE v.order_id=o.id AND v.state='locked' AND v.holder=o.seller AND v.listing_id=o.listing_id)
            ELSE NOT EXISTS(SELECT 1 FROM market_voucher_cards WHERE order_id=o.id) END
        AND EXISTS(SELECT 1 FROM market_voucher_events e JOIN market_financial_request_proofs p ON p.id=e.proof_id AND p.user_id=o.buyer WHERE e.object_kind='order' AND e.object_id=o.id AND e.action='ordered' AND e.actor=o.buyer)
        AND (o.paid_at IS NULL OR EXISTS(SELECT 1 FROM market_voucher_events e JOIN market_financial_request_proofs p ON p.id=e.proof_id AND p.user_id=o.buyer WHERE e.object_kind='order' AND e.object_id=o.id AND e.action='paid' AND e.actor=o.buyer AND e.created_at=o.paid_at))
        AND (o.state!='delivered' OR EXISTS(SELECT 1 FROM market_voucher_events e JOIN market_financial_request_proofs p ON p.id=e.proof_id AND p.user_id=e.actor WHERE e.object_kind='order' AND e.object_id=o.id AND e.action='delivered' AND e.actor!=o.buyer AND e.created_at=o.delivered_at)))",params![id],|r|r.get(0)).storage()
}
pub(crate) fn evidence_broken_tx(c: &Connection, code: &str, id: &str) -> Result<bool, AppError> {
    match code {
        "voucher_card_mismatch"=>card_broken(c,id),
        "voucher_order_mismatch"=>order_broken(c,id),
        "voucher_batch_mismatch"=>c.query_row("SELECT NOT EXISTS(SELECT 1 FROM market_voucher_batches b WHERE b.id=?1 AND b.quantity=(SELECT COUNT(*) FROM market_voucher_cards v WHERE v.batch_id=b.id) AND EXISTS(SELECT 1 FROM market_voucher_events e JOIN market_financial_request_proofs p ON p.id=e.proof_id AND p.user_id=b.issuer WHERE e.object_kind='batch' AND e.object_id=b.id AND e.actor=b.issuer AND e.action='issue'))",params![id],|r|r.get(0)).storage(),
        "voucher_export_mismatch"=>c.query_row("SELECT NOT EXISTS(SELECT 1 FROM market_voucher_exports x WHERE x.id=?1 AND EXISTS(SELECT 1 FROM market_voucher_events e JOIN market_financial_request_proofs p ON p.id=e.proof_id AND p.user_id=x.holder WHERE e.object_kind='export' AND e.object_id=x.id AND e.action='prepare' AND e.actor=x.holder)
            AND (x.state!='active' OR EXISTS(SELECT 1 FROM market_voucher_events e JOIN market_financial_request_proofs p ON p.id=e.proof_id AND p.user_id=x.holder WHERE e.object_kind='export' AND e.object_id=x.id AND e.action='activate' AND e.created_at=x.activated_at))
            AND x.quantity=(SELECT COUNT(*) FROM market_voucher_export_items i WHERE i.export_id=x.id)
            AND x.total_minor=(SELECT SUM(v.face_minor) FROM market_voucher_export_items i JOIN market_voucher_cards v ON v.id=i.card_id WHERE i.export_id=x.id)
            AND NOT EXISTS(SELECT 1 FROM market_voucher_cards v WHERE v.export_id=x.id AND NOT EXISTS(SELECT 1 FROM market_voucher_export_items i WHERE i.export_id=x.id AND i.card_id=v.id))
            AND (SELECT COUNT(*) FROM market_voucher_cards v WHERE v.export_id=x.id)=CASE WHEN state='void' THEN 0 ELSE quantity END
            AND (SELECT COALESCE(SUM(face_minor),0) FROM market_voucher_cards v WHERE v.export_id=x.id)=CASE WHEN state='void' THEN 0 ELSE total_minor END)",params![id],|r|r.get(0)).storage(),
        "voucher_orphan_journal"=>c.query_row("SELECT EXISTS(SELECT 1 FROM market_journal_transactions j WHERE j.id=?1 AND (j.source_kind='voucher' OR EXISTS(SELECT 1 FROM market_journal_postings p WHERE p.journal_id=j.id AND p.account_kind='voucher_outstanding')) AND NOT EXISTS(SELECT 1 FROM market_voucher_cards v WHERE v.id=j.source_id AND j.source_kind='voucher' AND ((j.action='issue' AND v.issued_journal=j.id) OR (j.action='redeem' AND v.redeemed_journal=j.id))))",params![id],|r|r.get(0)).storage(),
        _=>Err(invalid("Unknown voucher finding"))
    }
}
pub(crate) fn audit_tx(c: &Connection, time: &str) -> Result<usize, AppError> {
    let mut opened = 0;
    for (code, kind, sql) in [
        (
            "voucher_card_mismatch",
            "voucher_card",
            "SELECT id FROM market_voucher_cards",
        ),
        (
            "voucher_order_mismatch",
            "voucher_order",
            "SELECT id FROM market_voucher_orders",
        ),
        (
            "voucher_batch_mismatch",
            "voucher_batch",
            "SELECT id FROM market_voucher_batches",
        ),
        (
            "voucher_export_mismatch",
            "voucher_export",
            "SELECT id FROM market_voucher_exports",
        ),
        (
            "voucher_orphan_journal",
            "journal",
            "SELECT id FROM market_journal_transactions WHERE source_kind='voucher' UNION SELECT journal_id FROM market_journal_postings WHERE account_kind='voucher_outstanding'",
        ),
    ] {
        for id in crate::market_reconcile::fair_ids_tx(c, code, sql, vec![], time)? {
            if evidence_broken_tx(c, code, &id)? {
                opened += crate::market_reconcile::case_tx(c, code, kind, &id, time)?;
            }
        }
    }
    Ok(opened)
}
