//! Selling setup: the seller's payment profile and the listings (price
//! tiers) their cards are offered in.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};

/// A payment setup that passed `Payment::validated`: currency known, text
/// normalised, QR image decoded and checked. Requests build it before they
/// take the database lock.
pub(super) struct ValidPayment(Payment);
impl Payment {
    pub(super) fn validated(&self) -> Result<ValidPayment, AppError> {
        if !matches!(self.currency.as_str(), "USD" | "CNY") {
            return Err(invalid("Choose USD or CNY"));
        }
        if let Some(qr) = &self.qr {
            let png = qr.strip_prefix("data:image/png;base64,");
            let jpeg = qr.strip_prefix("data:image/jpeg;base64,");
            let raw = png
                .or(jpeg)
                .filter(|s| s.len() <= 90000)
                .ok_or_else(|| invalid("Use a PNG or JPEG payment QR image up to 64 KiB"))?;
            let bytes = STANDARD
                .decode(raw)
                .map_err(|_| invalid("Invalid payment QR image"))?;
            if bytes.len() > 65536
                || !(png.is_some() && bytes.starts_with(b"\x89PNG\r\n\x1a\n")
                    || jpeg.is_some() && bytes.starts_with(&[255, 216, 255]))
            {
                return Err(invalid("Invalid payment QR image"));
            }
        }
        Ok(ValidPayment(Payment {
            currency: self.currency.clone(),
            method: bounded(&self.method, 80)?,
            instructions: bounded(&self.instructions, 1000)?,
            qr: self.qr.clone(),
        }))
    }
}
/// A multiplier the seller may set now: hundredths within the Owner's range.
fn seller_multiplier(pricing: &Pricing, bps: i64) -> Result<(), AppError> {
    multiplier(bps)?;
    if pricing.effective(bps) != bps {
        return Err(invalid(
            "Choose a price multiplier within the allowed range",
        ));
    }
    Ok(())
}
pub(super) fn seller_open(c: &Connection, user: &str, time: &str) -> Result<Policy, AppError> {
    let policy = policy(c)?;
    verified(c, user)?;
    transferable(c)?;
    safe(c, user)?;
    if trust::seller_suspended_tx(c, user)? {
        return Err(AppError::Forbidden("Selling is suspended".into()));
    }
    let overdue: bool = c
        .query_row(
            &format!("SELECT {}", overdue_sql("?1", "?2")),
            params![user, time],
            |r| r.get(0),
        )
        .storage()?;
    if overdue {
        return Err(conflict(
            "Resolve the overdue payment before accepting new orders",
        ));
    }
    Ok(policy)
}
/// The seller's payment setup, as stored.
pub(super) fn seller_payment(c: &Connection, user: &str) -> Result<Option<Payment>, AppError> {
    c.query_row(
        "SELECT currency,method,instructions,qr FROM market_voucher_seller_payment WHERE seller=?1",
        params![user],
        |r| {
            Ok(Payment {
                currency: r.get(0)?,
                method: r.get(1)?,
                instructions: r.get(2)?,
                qr: r.get(3)?,
            })
        },
    )
    .optional()
    .storage()
}
/// Saves the payment setup and copies it onto every active listing, each a
/// new version so buyers re-review. Prices follow the face value, so a new
/// currency simply reprices the listings in it. Existing orders keep the
/// terms they were placed under. Saving the stored setup unchanged bumps no
/// version, so buyers mid-purchase are not sent back to review.
pub(super) fn save_payment(
    c: &Connection,
    a: &AuthSession,
    version: i64,
    payment: &ValidPayment,
    time: &str,
) -> Result<Value, AppError> {
    let payment = &payment.0;
    safe(c, &a.user_id)?;
    let user = &a.user_id;
    let stored = c
        .query_row(
            "SELECT version FROM market_voucher_seller_payment WHERE seller=?1",
            params![user],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .storage()?;
    let unchanged = match stored {
        Some(current) if current == version => seller_payment(c, user)?.as_ref() == Some(payment),
        None if version == 0 => false,
        _ => return Err(conflict("Inventory or terms changed; refresh and review")),
    };
    if !unchanged {
        let saved = if stored.is_some() {
            c.execute("UPDATE market_voucher_seller_payment SET currency=?3,method=?4,instructions=?5,qr=?6,version=version+1,updated_at=?7 WHERE seller=?1 AND version=?2",
                params![user,version,payment.currency,payment.method,payment.instructions,payment.qr,time]).storage()?
        } else {
            c.execute("INSERT INTO market_voucher_seller_payment(seller,currency,method,instructions,qr,version,updated_at) VALUES(?1,?2,?3,?4,?5,1,?6)",
                params![user,payment.currency,payment.method,payment.instructions,payment.qr,time]).storage()?
        };
        changed(saved, 1)?;
        let listings = c
            .prepare("SELECT id,face_minor,multiplier_bps FROM market_voucher_listings WHERE seller=?1 AND active=1")
            .storage()?
            .query_map(params![user], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))
            })
            .storage()?
            .collect::<crate::db::Result<Vec<_>>>()
            .storage()?;
        let pricing = Pricing::load(c, time)?;
        for (listing, face, bps) in &listings {
            let stored = pricing.stored(*face, &payment.currency, *bps);
            c.execute("UPDATE market_voucher_listings SET currency=?2,price_minor=?3,method=?4,instructions=?5,qr=?6,version=version+1 WHERE id=?1",params![listing,payment.currency,stored,payment.method,payment.instructions,payment.qr]).storage()?;
            record(c, "listing", listing, "edit", Some(a), "payment", time)?;
        }
    }
    // Receipts keep `delisted` (always 0 now) for clients that still read it;
    // an unchanged save is recorded too, so its receipt replays the same.
    record(c, "payment", user, "save", Some(a), "0", time)?;
    Ok(json!({"id": user, "delisted": 0}))
}
/// Counts cards per listing, in first-seen order.
fn tally(counts: &mut Vec<(String, usize)>, listing: String) {
    match counts.iter_mut().find(|(l, _)| *l == listing) {
        Some((_, n)) => *n += 1,
        None => counts.push((listing, 1)),
    }
}
/// The caller's unfrozen cards in `state`, as (id, face, listing), in the
/// order given.
fn own_cards(
    c: &Connection,
    a: &AuthSession,
    ids: &[String],
    state: &str,
) -> Result<Vec<(String, i64, Option<String>)>, AppError> {
    selection(ids)?;
    let list = serde_json::to_string(ids).map_err(|_| invalid("Invalid card list"))?;
    let mut found = c
        .prepare("SELECT id,face_minor,listing_id FROM market_voucher_cards WHERE id IN(SELECT value FROM json_each(?1)) AND holder=?2 AND state=?3 AND frozen=0")
        .storage()?
        .query_map(params![list, a.user_id, state], |r| {
            Ok((r.get::<_, String>(0)?, (r.get::<_, i64>(1)?, r.get::<_, Option<String>>(2)?)))
        })
        .storage()?
        .collect::<crate::db::Result<std::collections::HashMap<_, _>>>()
        .storage()?;
    ids.iter()
        .map(|card| {
            let (face, listing) = found
                .remove(card)
                .ok_or_else(|| conflict("Inventory or terms changed; refresh and review"))?;
            Ok((card.clone(), face, listing))
        })
        .collect()
}
/// The seller's active listing for one face at one multiplier (a price
/// tier), opened from the payment setup when there is none.
fn tier(
    c: &Connection,
    a: &AuthSession,
    pricing: &Pricing,
    payment: &Payment,
    face: i64,
    bps: i64,
    time: &str,
) -> Result<String, AppError> {
    let existing = c
        .query_row(
            "SELECT id FROM market_voucher_listings WHERE seller=?1 AND face_minor=?2 AND multiplier_bps=?3 AND active=1",
            params![a.user_id, face, bps],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .storage()?;
    if let Some(listing) = existing {
        return Ok(listing);
    }
    let listing = id();
    let stored = pricing.stored(face, &payment.currency, bps);
    c.execute("INSERT INTO market_voucher_listings(id,seller,face_minor,currency,price_minor,multiplier_bps,method,instructions,qr,active,version,created_at)
        VALUES(?1,?2,?3,?4,?5,?10,?6,?7,?8,1,1,?9)",params![listing,a.user_id,face,payment.currency,stored,payment.method,payment.instructions,payment.qr,time,bps]).storage()?;
    record(c, "listing", &listing, "publish", Some(a), "", time)?;
    Ok(listing)
}
/// Closes a listing with nothing left on sale or reserved; its terms are
/// kept as a record and a later listing at that price opens a new one.
pub(super) fn close_if_empty(
    c: &Connection,
    a: &AuthSession,
    listing: &str,
    time: &str,
) -> Result<(), AppError> {
    let closed = c.execute("UPDATE market_voucher_listings SET active=0,version=version+1 WHERE id=?1 AND active=1
        AND NOT EXISTS(SELECT 1 FROM market_voucher_cards WHERE listing_id=?1 AND state IN('listed','locked'))",params![listing]).storage()?;
    if closed > 0 {
        record(c, "listing", listing, "delist", Some(a), "empty", time)?;
    }
    Ok(())
}
/// Lists unused cards, of any faces, at the face value (at the live rate in
/// CNY) times `multiplier_bps`, paid through the seller's payment setup. Each
/// card gets a new code: a code seen while it was unused stops working, and
/// no one sees the new one until a buyer receives the card.
pub(super) fn list_cards(
    c: &Connection,
    vault: &Vault,
    a: &AuthSession,
    ids: &[String],
    multiplier_bps: i64,
    time: &str,
) -> Result<Value, AppError> {
    list(c, Some(vault), a, ids, multiplier_bps, time)
}
/// Lists cards issued earlier in the same request. Their codes are the ones
/// issuing just generated, which no one has seen, so they are kept.
pub(super) fn list_issued(
    c: &Connection,
    a: &AuthSession,
    ids: &[String],
    multiplier_bps: i64,
    time: &str,
) -> Result<Value, AppError> {
    list(c, None, a, ids, multiplier_bps, time)
}
/// `recode` replaces each card's code; `None` keeps codes no one has seen.
fn list(
    c: &Connection,
    recode: Option<&Vault>,
    a: &AuthSession,
    ids: &[String],
    multiplier_bps: i64,
    time: &str,
) -> Result<Value, AppError> {
    let pricing = Pricing::load(c, time)?;
    seller_multiplier(&pricing, multiplier_bps)?;
    seller_open(c, &a.user_id, time)?;
    let payment = seller_payment(c, &a.user_id)?
        .ok_or_else(|| conflict("Set up how buyers pay you before listing"))?;
    let cards = own_cards(c, a, ids, "held")?;
    let mut listings: Vec<(String, usize)> = Vec::new();
    for (card, face, _) in &cards {
        let listing = tier(c, a, &pricing, &payment, *face, multiplier_bps, time)?;
        changed(c.execute("UPDATE market_voucher_cards SET state='listed',listing_id=?3,version=version+1 WHERE id=?1 AND holder=?2 AND state='held' AND frozen=0",params![card,a.user_id,listing]).storage()?,1)?;
        if let Some(vault) = recode {
            cards::assign_code(c, vault, card)?;
        }
        tally(&mut listings, listing);
    }
    for (listing, added) in &listings {
        record(
            c,
            "listing",
            listing,
            "restock",
            Some(a),
            &added.to_string(),
            time,
        )?;
    }
    let listings: Vec<_> = listings.into_iter().map(|(l, _)| l).collect();
    Ok(json!({"id": listings[0], "listings": listings}))
}
/// Moves listed cards to another price. Cards reserved by an order keep the
/// price the buyer saw. Listings left empty close.
pub(super) fn reprice_cards(
    c: &Connection,
    a: &AuthSession,
    ids: &[String],
    multiplier_bps: i64,
    time: &str,
) -> Result<Value, AppError> {
    let pricing = Pricing::load(c, time)?;
    seller_multiplier(&pricing, multiplier_bps)?;
    seller_open(c, &a.user_id, time)?;
    let payment = seller_payment(c, &a.user_id)?
        .ok_or_else(|| conflict("Set up how buyers pay you before listing"))?;
    let cards = own_cards(c, a, ids, "listed")?;
    let mut sources = Vec::new();
    let mut targets = Vec::new();
    let mut last = None;
    for (card, face, from) in &cards {
        let from = from.clone().ok_or_else(missing)?;
        let listing = tier(c, a, &pricing, &payment, *face, multiplier_bps, time)?;
        if from != listing {
            changed(c.execute("UPDATE market_voucher_cards SET listing_id=?3,version=version+1 WHERE id=?1 AND holder=?2 AND state='listed' AND frozen=0",params![card,a.user_id,listing]).storage()?,1)?;
            tally(&mut sources, from);
            tally(&mut targets, listing.clone());
        }
        last = Some(listing);
    }
    for (listing, moved) in &sources {
        record(
            c,
            "listing",
            listing,
            "withdraw",
            Some(a),
            &moved.to_string(),
            time,
        )?;
        close_if_empty(c, a, listing, time)?;
    }
    for (listing, moved) in &targets {
        record(
            c,
            "listing",
            listing,
            "restock",
            Some(a),
            &moved.to_string(),
            time,
        )?;
    }
    // Cards already at this price make a no-op; the receipt names the tier.
    Ok(json!({"id": last.ok_or_else(missing)?}))
}
/// Returns listed cards to unused. Their code is unchanged: no one has seen
/// it, and the holder can view it now. Listings left empty close.
pub(super) fn unlist_cards(
    c: &Connection,
    a: &AuthSession,
    ids: &[String],
    time: &str,
) -> Result<Value, AppError> {
    let cards = own_cards(c, a, ids, "listed")?;
    let mut sources = Vec::new();
    for (card, _, from) in &cards {
        changed(c.execute("UPDATE market_voucher_cards SET state='held',listing_id=NULL,version=version+1 WHERE id=?1 AND holder=?2 AND state='listed' AND frozen=0",params![card,a.user_id]).storage()?,1)?;
        tally(&mut sources, from.clone().ok_or_else(missing)?);
    }
    for (listing, removed) in &sources {
        record(
            c,
            "listing",
            listing,
            "withdraw",
            Some(a),
            &removed.to_string(),
            time,
        )?;
        close_if_empty(c, a, listing, time)?;
    }
    Ok(json!({"id": sources[0].0}))
}
