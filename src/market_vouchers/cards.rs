use super::*;
use rand::{RngCore, rngs::OsRng};

pub(super) fn remaining_issue_minor(
    c: &Connection,
    issuer: &str,
    policy: &Policy,
) -> Result<i64, AppError> {
    let issued: i64 = c
        .query_row(
            "SELECT COALESCE(SUM(v.face_minor), 0)
         FROM market_voucher_batches b JOIN market_voucher_cards v ON v.batch_id=b.id
         WHERE b.issuer=?1 AND v.state!='redeemed'",
            params![issuer],
            |row| row.get(0),
        )
        .storage()?;
    Ok(policy.outstanding_minor.saturating_sub(issued).max(0))
}
pub(super) fn issue(
    c: &Connection,
    a: &AuthSession,
    face: i64,
    quantity: i64,
    time: &str,
) -> Result<Value, AppError> {
    let p = policy(c)?;
    if !FACES.contains(&face) || !(1..=MAX_BATCH as i64).contains(&quantity) {
        return Err(invalid("Invalid voucher denomination or quantity"));
    }
    let total = face * quantity;
    safe(c, &a.user_id)?;
    crate::market_wallet::reconcile_wallet_tx(c, &a.user_id)?;
    if mintable(c, &a.user_id, time)? < units_from_minor(total)? {
        return Err(conflict(
            "Insufficient available funds after service commitments",
        ));
    }
    if total > remaining_issue_minor(c, &a.user_id, &p)? {
        return Err(conflict("Outstanding voucher inventory limit exceeded"));
    }
    let batch = id();
    c.execute(
        "INSERT INTO market_voucher_batches(id,issuer,face_minor,quantity,created_at)
         VALUES(?1,?2,?3,?4,?5)",
        params![batch, a.user_id, face, quantity, time],
    )
    .storage()?;
    let units = units_from_minor(face)?;
    for _ in 0..quantity {
        let card = id();
        let journal = crate::market_wallet::debit_available_tx(
            c,
            &a.user_id,
            units,
            "voucher_outstanding",
            &card,
            "voucher",
            &card,
            "issue",
            time,
        )?;
        c.execute(
            "INSERT INTO market_voucher_cards(id,batch_id,face_minor,holder,state,issued_journal)
             VALUES(?1,?2,?3,?4,'held',?5)",
            params![card, batch, face, a.user_id, journal.id],
        )
        .storage()?;
    }
    record(c, "batch", &batch, "issue", Some(a), "", time)?;
    Ok(json!({"id":batch}))
}

fn secret(prefix: &str) -> Result<String, AppError> {
    let mut bytes = [0u8; 24];
    OsRng
        .try_fill_bytes(&mut bytes)
        .map_err(|_| AppError::Internal("Voucher randomness unavailable".into()))?;
    Ok(format!("{prefix}{}", hex::encode_upper(bytes)))
}
pub(super) fn prepare(
    c: &Connection,
    a: &AuthSession,
    ids: &[String],
    time: &str,
) -> Result<Value, AppError> {
    selection(ids)?;
    safe(c, &a.user_id)?;
    let export = id();
    let expires_at = after(time, 15)?;
    let token = secret("ACK-")?;
    let mut faces = Vec::with_capacity(ids.len());
    for card in ids {
        let face = c
            .query_row(
                "SELECT face_minor FROM market_voucher_cards
             WHERE id=?1 AND holder=?2 AND state='held' AND frozen=0",
                params![card, a.user_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .storage()?
            .ok_or_else(missing)?;
        faces.push(face);
    }
    let total = faces.iter().sum::<i64>();
    allow_outgoing(c, &a.user_id, total, time)?;
    c.execute(
        "INSERT INTO market_voucher_exports(id,holder,quantity,total_minor,ack_hash,state,expires_at,created_at)
         VALUES(?1,?2,?3,?4,?5,'draft',?6,?7)",
        params![export, a.user_id, ids.len() as i64, total, digest(&token), expires_at, time],
    ).storage()?;
    let mut codes = Vec::with_capacity(ids.len());
    for (card, face) in ids.iter().zip(faces) {
        let code = secret("VC-")?;
        let locked = c.execute(
            "UPDATE market_voucher_cards SET state='draft', export_id=?3, code_hash=?4, version=version+1
             WHERE id=?1 AND state='held' AND holder=?2 AND frozen=0",
            params![card, a.user_id, export, digest(&code)],
        ).storage()?;
        changed(locked, 1)?;
        c.execute(
            "INSERT INTO market_voucher_export_items(export_id,card_id) VALUES(?1,?2)",
            params![export, card],
        )
        .storage()?;
        codes.push(json!({"faceMinor":face,"code":code}));
    }
    record(c, "export", &export, "prepare", Some(a), "", time)?;
    // The receipt persists only the export ID. Lost draft bodies can be voided.
    Ok(json!({"id":export,"codes":codes,"token":token,"expiresAt":expires_at}))
}
pub(super) fn activate(
    c: &Connection,
    a: &AuthSession,
    export: &str,
    token: &str,
    time: &str,
) -> Result<Value, AppError> {
    let (count, minor): (usize, i64) = c
        .query_row(
            "SELECT quantity, total_minor FROM market_voucher_exports
         WHERE id=?1 AND holder=?2 AND state='draft' AND ack_hash=?3
           AND julianday(expires_at)>julianday(?4)",
            params![export, a.user_id, digest(token), time],
            |row| Ok((row.get::<_, i64>(0)? as usize, row.get(1)?)),
        )
        .optional()
        .storage()?
        .ok_or_else(|| conflict("Draft expired or its activation token is unavailable"))?;
    safe(c, &a.user_id)?;
    allow_outgoing(c, &a.user_id, minor, time)?;
    if audit::evidence_broken_tx(c, "voucher_export_mismatch", export)? {
        return Err(conflict("Export inventory needs reconciliation"));
    }
    let ids = c
        .prepare("SELECT id FROM market_voucher_cards WHERE export_id=?1 AND state='draft'")
        .storage()?
        .query_map(params![export], |r| r.get::<_, String>(0))
        .storage()?
        .collect::<crate::db::Result<Vec<_>>>()
        .storage()?;
    for id in ids {
        if audit::card_broken(c, &id)? {
            return Err(conflict("Card funding or custody needs reconciliation"));
        }
    }
    let activated = c
        .execute(
            "UPDATE market_voucher_cards SET holder=NULL, state='exported', version=version+1
         WHERE export_id=?1 AND holder=?2 AND state='draft' AND frozen=0",
            params![export, a.user_id],
        )
        .storage()?;
    changed(activated, count)?;
    c.execute(
        "UPDATE market_voucher_exports SET state='active',activated_at=?2 WHERE id=?1",
        params![export, time],
    )
    .storage()?;
    record(c, "export", export, "activate", Some(a), "", time)?;
    Ok(json!({"id":export}))
}
fn void(c: &Connection, export: &str) -> Result<(), AppError> {
    changed(
        c.execute(
            "UPDATE market_voucher_exports SET state='void' WHERE id=?1 AND state='draft'",
            params![export],
        )
        .storage()?,
        1,
    )?;
    c.execute(
        "UPDATE market_voucher_cards SET state='held', export_id=NULL, code_hash=NULL, version=version+1
         WHERE export_id=?1 AND state='draft'", params![export],
    ).storage()?;
    Ok(())
}
pub(super) fn cancel(
    c: &Connection,
    a: &AuthSession,
    export: &str,
    time: &str,
) -> Result<Value, AppError> {
    let owned: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM market_voucher_exports
         WHERE id=?1 AND holder=?2 AND state='draft')",
            params![export, a.user_id],
            |row| row.get(0),
        )
        .storage()?;
    if !owned {
        return Err(missing());
    }
    if audit::evidence_broken_tx(c, "voucher_export_mismatch", export)? {
        return Err(conflict("Export inventory needs reconciliation"));
    }
    void(c, export)?;
    record(c, "export", export, "cancel", Some(a), "", time)?;
    Ok(json!({"id":export}))
}
pub(super) fn expire_exports(c: &Connection, time: &str) -> Result<(), AppError> {
    let ids = c.prepare(
        "SELECT id FROM market_voucher_exports x WHERE state='draft' AND julianday(expires_at)<=julianday(?1)
         AND NOT EXISTS(SELECT 1 FROM market_finance_reconciliation_cases f WHERE f.status='open'
             AND f.code='voucher_export_mismatch' AND f.object_id=x.id)
         ORDER BY expires_at LIMIT 100",
    ).storage()?.query_map(params![time], |row| row.get::<_, String>(0)).storage()?
      .collect::<crate::db::Result<Vec<_>>>().storage()?;
    for id in ids {
        if audit::evidence_broken_tx(c, "voucher_export_mismatch", &id)? {
            crate::market_reconcile::case_tx(
                c,
                "voucher_export_mismatch",
                "voucher_export",
                &id,
                time,
            )?;
            continue;
        }
        void(c, &id)?;
        record(c, "export", &id, "expire", None, "", time)?;
    }
    Ok(())
}
pub(super) enum Credential<'a> {
    Held(&'a str),
    Bearer(&'a str),
}
pub(super) fn redeem(
    c: &Connection,
    a: &AuthSession,
    credential: Credential<'_>,
    time: &str,
) -> Result<Value, AppError> {
    safe(c, &a.user_id)?;
    let id_and_face =
        |row: &crate::db::Row<'_>| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?));
    let (card, face) = match credential {
        Credential::Held(id) => c
            .query_row(
                "SELECT id, face_minor FROM market_voucher_cards
             WHERE id=?1 AND holder=?2 AND state='held' AND frozen=0",
                params![id, a.user_id],
                id_and_face,
            )
            .optional()
            .storage()?
            .ok_or_else(missing)?,
        Credential::Bearer(code) => {
            let normalized = code.trim().to_ascii_uppercase();
            if normalized.len() != 51 || !normalized.starts_with("VC-") {
                return Err(missing());
            }
            let (id, minor) = c
                .query_row(
                    "SELECT id, face_minor FROM market_voucher_cards
                 WHERE code_hash=?1 AND state='exported' AND frozen=0",
                    params![digest(normalized)],
                    id_and_face,
                )
                .optional()
                .storage()?
                .ok_or_else(missing)?;
            crate::market_risk::require_incoming_tx(
                c,
                &a.user_id,
                units_from_minor(minor)?,
                time,
                true,
            )?;
            (id, minor)
        }
    };
    if audit::card_broken(c, &card)? {
        return Err(conflict("Voucher funding needs reconciliation"));
    }
    crate::market_wallet::reconcile_wallet_tx(c, &a.user_id)?;
    let result = crate::market_wallet::credit_wallet_from_liability_tx(
        c,
        &a.user_id,
        units_from_minor(face)?,
        "voucher_outstanding",
        &card,
        "voucher",
        &card,
        "redeem",
        time,
    )?;
    if !result.inserted {
        return Err(conflict("Voucher redemption evidence mismatch"));
    }
    let redeemed = c
        .execute(
            "UPDATE market_voucher_cards SET state='redeemed', holder=NULL, redeemed_journal=?2,
             redeemed_by=?3, redeemed_at=?4, version=version+1
         WHERE id=?1 AND state IN('held','exported') AND frozen=0",
            params![card, result.id, a.user_id, time],
        )
        .storage()?;
    changed(redeemed, 1)?;
    record(c, "card", &card, "redeem", Some(a), "", time)?;
    Ok(json!({"id":card, "creditedMinor":face}))
}
/// Redeems several unused cards at once; the receipt is one redemption
/// record whose note carries the credited total for replays.
pub(super) fn redeem_held(
    c: &Connection,
    a: &AuthSession,
    ids: &[String],
    time: &str,
) -> Result<Value, AppError> {
    selection(ids)?;
    let mut credited = 0i64;
    for card in ids {
        let value = redeem(c, a, Credential::Held(card), time)?;
        credited += value["creditedMinor"].as_i64().ok_or_else(missing)?;
    }
    let redemption = id();
    record(
        c,
        "redemption",
        &redemption,
        "redeem",
        Some(a),
        &credited.to_string(),
        time,
    )?;
    Ok(json!({"id":redemption, "creditedMinor":credited, "quantity":ids.len()}))
}
