use super::*;
use crate::market_notifications::enqueue_user_notification_tx;
use rand::{RngCore, rngs::OsRng};

/// Codes use digits and letters without the look-alikes 0 O o 1 l I.
const CODE_ALPHABET: &[u8] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz";
const CODE_LEN: usize = 8;
/// Failed code redemptions allowed per account, and per address, per hour.
pub(super) const REDEEM_FAILURES_PER_HOUR: i64 = 10;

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
    vault: &Vault,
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
        assign_code(c, vault, &card)?;
    }
    record(c, "batch", &batch, "issue", Some(a), "", time)?;
    Ok(json!({"id":batch}))
}

/// The cards of one issued batch.
pub(super) fn batch_cards(c: &Connection, batch: &str) -> Result<Vec<String>, AppError> {
    c.prepare("SELECT id FROM market_voucher_cards WHERE batch_id=?1 ORDER BY id")
        .storage()?
        .query_map(params![batch], |r| r.get::<_, String>(0))
        .storage()?
        .collect::<crate::db::Result<Vec<_>>>()
        .storage()
}

fn new_code() -> Result<String, AppError> {
    // Rejection sampling keeps every character equally likely.
    let limit = (256 / CODE_ALPHABET.len() * CODE_ALPHABET.len()) as u8;
    let mut code = String::with_capacity(CODE_LEN);
    let mut buffer = [0u8; 32];
    while code.len() < CODE_LEN {
        OsRng
            .try_fill_bytes(&mut buffer)
            .map_err(|_| AppError::Internal("Voucher randomness unavailable".into()))?;
        for byte in buffer {
            if byte < limit && code.len() < CODE_LEN {
                code.push(CODE_ALPHABET[byte as usize % CODE_ALPHABET.len()] as char);
            }
        }
    }
    Ok(code)
}
/// Whether `code` has the shape of a current card code.
pub(super) fn is_code(code: &str) -> bool {
    code.len() == CODE_LEN && code.bytes().all(|b| CODE_ALPHABET.contains(&b))
}
/// Gives the card a fresh code, replacing any earlier one; the new code has
/// not been viewed yet.
pub(super) fn assign_code(c: &Connection, vault: &Vault, card: &str) -> Result<(), AppError> {
    for _ in 0..8 {
        let code = new_code()?;
        let tags = vault.voucher_code_tags(&code);
        if code_card(c, &tags)?.is_some() {
            continue;
        }
        // The first tag is the current key's, the one new codes are stored under.
        let tag = tags
            .first()
            .ok_or_else(|| AppError::Internal("market payment key unavailable".into()))?;
        let (cipher, nonce, key) = vault.seal_voucher_code(card, &code)?;
        let count = c
            .execute(
                "UPDATE market_voucher_cards SET code_lookup=?2,code_cipher=?3,code_nonce=?4,
                    code_key_version=?5,code_revealed_at=NULL
                 WHERE id=?1 AND state IN('held','listed','locked')",
                params![card, tag, cipher, nonce, key],
            )
            .storage()?;
        return changed(count, 1);
    }
    Err(AppError::Internal("Voucher code space exhausted".into()))
}
fn code_card(c: &Connection, tags: &[String]) -> Result<Option<String>, AppError> {
    for tag in tags {
        let found = c
            .query_row(
                "SELECT id FROM market_voucher_cards WHERE code_lookup=?1",
                params![tag],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .storage()?;
        if found.is_some() {
            return Ok(found);
        }
    }
    Ok(None)
}
/// Gives codes to cards issued before codes existed, a bounded batch per run.
pub(super) fn backfill_codes(c: &Connection, vault: &Vault) -> Result<usize, AppError> {
    let ids = c
        .prepare(
            "SELECT id FROM market_voucher_cards WHERE code_cipher IS NULL
             AND state IN('held','listed','locked') ORDER BY id LIMIT 200",
        )
        .storage()?
        .query_map([], |r| r.get::<_, String>(0))
        .storage()?
        .collect::<crate::db::Result<Vec<_>>>()
        .storage()?;
    for card in &ids {
        assign_code(c, vault, card)?;
    }
    Ok(ids.len())
}

/// Shows the codes of the caller's unused cards. Cards keep their state;
/// the first view of each code uses the holder's daily outflow budget, since
/// whoever has the code can redeem the card. Each view is recorded.
pub(super) fn reveal(
    c: &Connection,
    vault: &Vault,
    a: &AuthSession,
    ids: &[String],
    time: &str,
) -> Result<Value, AppError> {
    selection(ids)?;
    safe(c, &a.user_id)?;
    let list = serde_json::to_string(ids).map_err(|_| invalid("Invalid card list"))?;
    let rows = c
        .prepare(
            "SELECT id,face_minor,code_cipher IS NOT NULL,code_revealed_at IS NULL FROM market_voucher_cards
             WHERE id IN(SELECT value FROM json_each(?1)) AND holder=?2 AND state='held' AND frozen=0",
        )
        .storage()?
        .query_map(params![list, a.user_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                (r.get::<_, i64>(1)?, r.get::<_, bool>(2)?, r.get::<_, bool>(3)?),
            ))
        })
        .storage()?
        .collect::<crate::db::Result<std::collections::HashMap<_, _>>>()
        .storage()?;
    let mut fresh = 0i64;
    for card in ids {
        let &(face, coded, unseen) = rows.get(card).ok_or_else(|| {
            AppError::coded_conflict(
                "VOUCHER_CODE_UNAVAILABLE",
                "Only unused cards show their code",
                json!({"cardId": card}),
            )
        })?;
        if !coded {
            assign_code(c, vault, card)?;
        }
        if unseen {
            fresh += face;
        }
    }
    if fresh > 0 {
        reveal_budget(c, &a.user_id, fresh, time)?;
    }
    let sealed = c
        .prepare(
            "SELECT id,code_cipher,code_nonce,code_key_version FROM market_voucher_cards
             WHERE id IN(SELECT value FROM json_each(?1))",
        )
        .storage()?
        .query_map(params![list], |r| {
            Ok((
                r.get::<_, String>(0)?,
                (
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ),
            ))
        })
        .storage()?
        .collect::<crate::db::Result<std::collections::HashMap<_, _>>>()
        .storage()?;
    let mut codes = Vec::with_capacity(ids.len());
    for card in ids {
        let (cipher, nonce, key) = sealed.get(card).ok_or_else(missing)?;
        let code = vault.open_voucher_code(card, cipher, nonce, *key)?;
        codes.push(json!({"cardId": card, "faceMinor": rows[card].0, "code": code.as_str()}));
    }
    c.execute(
        "UPDATE market_voucher_cards SET code_revealed_at=COALESCE(code_revealed_at,?2) WHERE id IN(SELECT value FROM json_each(?1))",
        params![list, time],
    )
    .storage()?;
    let reveal = id();
    record(
        c,
        "reveal",
        &reveal,
        "reveal",
        Some(a),
        &ids.join(","),
        time,
    )?;
    Ok(json!({"id": reveal, "codes": codes}))
}
/// The shared daily outflow budget, without the single-transfer cap: codes
/// may be viewed in bulk, and each card's value counts once.
fn reveal_budget(c: &Connection, user: &str, minor: i64, time: &str) -> Result<(), AppError> {
    let policy = transferable(c)?;
    let remaining = outflow_remaining(c, &policy, user, time)?;
    if units_from_minor(minor)? > remaining {
        return Err(AppError::coded_conflict(
            "VOUCHER_REVEAL_LIMIT",
            "Viewing these codes would exceed today's wallet outflow limit",
            json!({"remainingMinor": crate::market_common::floor_minor_units(remaining)}),
        ));
    }
    Ok(())
}

struct Found {
    id: String,
    face: i64,
    state: String,
    holder: Option<String>,
    listing: Option<String>,
    frozen: bool,
}
fn found(r: &crate::db::Row<'_>) -> crate::db::Result<Found> {
    Ok(Found {
        id: r.get(0)?,
        face: r.get(1)?,
        state: r.get(2)?,
        holder: r.get(3)?,
        listing: r.get(4)?,
        frozen: r.get(5)?,
    })
}
const FOUND: &str = "SELECT id,face_minor,state,holder,listing_id,frozen FROM market_voucher_cards";

/// Redeems the caller's own unused cards into their wallet.
pub(super) fn redeem_cards(
    c: &Connection,
    a: &AuthSession,
    ids: &[String],
    time: &str,
) -> Result<Value, AppError> {
    selection(ids)?;
    safe(c, &a.user_id)?;
    let list = serde_json::to_string(ids).map_err(|_| invalid("Invalid card list"))?;
    let mut cards = c
        .prepare(&format!(
            "{FOUND} WHERE id IN(SELECT value FROM json_each(?1)) AND holder=?2 AND state='held' AND frozen=0"
        ))
        .storage()?
        .query_map(params![list, a.user_id], found)
        .storage()?
        .map(|f| f.map(|f| (f.id.clone(), f)))
        .collect::<crate::db::Result<std::collections::HashMap<_, _>>>()
        .storage()?;
    // Each credit keeps the wallet reconciled, so one check covers the batch.
    crate::market_wallet::reconcile_wallet_tx(c, &a.user_id)?;
    let mut credited = 0i64;
    for card in ids {
        let f = cards.remove(card).ok_or_else(missing)?;
        credited += redeem(c, a, &f, time)?;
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

/// Failed code attempts in the last hour, by this account or address.
fn failures(c: &Connection, user: &str, ip: &str, time: &str) -> Result<(i64, i64), AppError> {
    c.query_row(
        "SELECT (SELECT COUNT(*) FROM market_voucher_redeem_failures WHERE user_id=?1 AND julianday(created_at)>julianday(?3)-1.0/24),
                (SELECT COUNT(*) FROM market_voucher_redeem_failures WHERE ip=?2 AND julianday(created_at)>julianday(?3)-1.0/24)",
        params![user, ip, time],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .storage()
}
/// Records a failed code attempt; it runs in its own transaction because the
/// failed redemption itself rolls back.
pub(super) fn record_failure(
    c: &Connection,
    user: &str,
    ip: &str,
    time: &str,
) -> Result<(), AppError> {
    c.execute(
        "INSERT INTO market_voucher_redeem_failures(user_id,ip,created_at) VALUES(?1,?2,?3)",
        params![user, ip, time],
    )
    .storage()?;
    Ok(())
}
pub(super) fn prune_failures(c: &Connection, time: &str) -> Result<(), AppError> {
    c.execute(
        "DELETE FROM market_voucher_redeem_failures WHERE julianday(created_at)<=julianday(?1)-1",
        params![time],
    )
    .storage()?;
    Ok(())
}

/// Redeems whatever card the code belongs to: an unused or listed card (a
/// listed card leaves its listing), or a card exported before codes were
/// shown on site. Cards reserved by an order or frozen are refused. Another
/// account's card checks the caller's incoming limit, and its holder is told.
pub(super) fn redeem_code(
    c: &Connection,
    vault: &Vault,
    a: &AuthSession,
    code: &str,
    ip: &str,
    time: &str,
) -> Result<Value, AppError> {
    let (by_user, by_ip) = failures(c, &a.user_id, ip, time)?;
    if by_user >= REDEEM_FAILURES_PER_HOUR || by_ip >= REDEEM_FAILURES_PER_HOUR {
        return Err(AppError::TooManyRequests(
            "Too many incorrect voucher codes; try again in an hour".into(),
        ));
    }
    let code = code.trim();
    let f = if is_code(code) {
        let mut hit = None;
        for tag in vault.voucher_code_tags(code) {
            hit = c
                .query_row(
                    &format!("{FOUND} WHERE code_lookup=?1"),
                    params![tag],
                    found,
                )
                .optional()
                .storage()?;
            if hit.is_some() {
                break;
            }
        }
        hit
    } else {
        let legacy = code.to_ascii_uppercase();
        if legacy.len() == 51 && legacy.starts_with("VC-") {
            c.query_row(
                &format!("{FOUND} WHERE code_hash=?1"),
                params![digest(legacy)],
                found,
            )
            .optional()
            .storage()?
        } else {
            None
        }
    }
    .ok_or_else(missing)?;
    match f.state.as_str() {
        "redeemed" => {
            return Err(AppError::coded_conflict(
                "VOUCHER_ALREADY_REDEEMED",
                "This voucher was already redeemed",
                json!({}),
            ));
        }
        "held" | "listed" | "exported" => {}
        // A reserved card's code was replaced when it was listed.
        _ => return Err(missing()),
    }
    if f.frozen {
        return Err(AppError::coded_conflict(
            "VOUCHER_FROZEN",
            "This voucher is frozen for review",
            json!({}),
        ));
    }
    safe(c, &a.user_id)?;
    let other = f.holder.as_deref() != Some(a.user_id.as_str());
    // An on-site card still belongs to its holder: while their finances are
    // under review, a code they handed out cannot move the value away either.
    // (Legacy exports were activated for third parties and keep redeeming.)
    if let (true, "held" | "listed", Some(holder)) = (other, f.state.as_str(), f.holder.as_deref())
    {
        safe(c, holder)?;
    }
    if other {
        crate::market_risk::require_incoming_tx(
            c,
            &a.user_id,
            units_from_minor(f.face)?,
            time,
            true,
        )?;
    }
    crate::market_wallet::reconcile_wallet_tx(c, &a.user_id)?;
    let credited = redeem(c, a, &f, time)?;
    if let (true, Some(holder)) = (other, f.holder.as_deref()) {
        enqueue_user_notification_tx(
            c,
            "buyer",
            holder,
            "voucher_card_redeemed",
            "voucher_card",
            &f.id,
            &format!("voucher-card:{}:redeemed", f.id),
            json!({"cardId": f.id, "amountUnits": units_from_minor(f.face)?.to_string(), "wasListed": f.state == "listed"}),
            time,
        )?;
    }
    Ok(json!({"id": f.id, "creditedMinor": credited}))
}

/// Credits the card's face value to the caller and closes the card. A listed
/// card leaves its listing, which closes once it has nothing left to sell.
/// The caller reconciles the caller's wallet first, once per request.
fn redeem(c: &Connection, a: &AuthSession, f: &Found, time: &str) -> Result<i64, AppError> {
    if audit::card_broken(c, &f.id)? {
        return Err(conflict("Voucher funding needs reconciliation"));
    }
    let result = crate::market_wallet::credit_wallet_from_liability_tx(
        c,
        &a.user_id,
        units_from_minor(f.face)?,
        "voucher_outstanding",
        &f.id,
        "voucher",
        &f.id,
        "redeem",
        time,
    )?;
    if !result.inserted {
        return Err(conflict("Voucher redemption evidence mismatch"));
    }
    let redeemed = c
        .execute(
            "UPDATE market_voucher_cards SET state='redeemed', holder=NULL, listing_id=NULL,
                redeemed_from=holder, redeemed_journal=?2, redeemed_by=?3, redeemed_at=?4,
                code_cipher=NULL, code_nonce=NULL, code_key_version=NULL, version=version+1
             WHERE id=?1 AND state IN('held','listed','exported') AND frozen=0",
            params![f.id, result.id, a.user_id, time],
        )
        .storage()?;
    changed(redeemed, 1)?;
    record(c, "card", &f.id, "redeem", Some(a), "", time)?;
    if let Some(listing) = &f.listing {
        listings::close_if_empty(c, a, listing, time)?;
    }
    Ok(f.face)
}
