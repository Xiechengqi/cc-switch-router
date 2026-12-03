use super::*;
use crate::market_notifications::enqueue_user_notification_tx;
use base64::{Engine, engine::general_purpose::STANDARD};

impl Payment {
    fn validate(&self) -> Result<(), AppError> {
        if !matches!(self.currency.as_str(), "USD" | "CNY") {
            return Err(invalid("Choose USD or CNY"));
        }
        bounded(&self.method, 80)?;
        bounded(&self.instructions, 1000)?;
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
        Ok(())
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
fn seller_open(c: &Connection, user: &str, time: &str) -> Result<Policy, AppError> {
    let policy = policy(c)?;
    verified(c, user)?;
    transferable(c)?;
    safe(c, user)?;
    if trust::seller_suspended_tx(c, user)? {
        return Err(AppError::Forbidden("Selling is suspended".into()));
    }
    let overdue:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM market_voucher_unsettled_payments WHERE seller=?1 AND julianday(paid_at)<=julianday(?2)-1.0/24)",params![user,time],|r|r.get(0)).storage()?;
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
/// terms they were placed under.
pub(super) fn save_payment(
    c: &Connection,
    a: &AuthSession,
    version: i64,
    payment: &Payment,
    time: &str,
) -> Result<Value, AppError> {
    payment.validate()?;
    safe(c, &a.user_id)?;
    let user = &a.user_id;
    let method = bounded(&payment.method, 80)?;
    let instructions = bounded(&payment.instructions, 1000)?;
    let current: Option<String> = c
        .query_row(
            "SELECT currency FROM market_voucher_seller_payment WHERE seller=?1",
            params![user],
            |r| r.get(0),
        )
        .optional()
        .storage()?;
    let saved = if current.is_some() {
        c.execute("UPDATE market_voucher_seller_payment SET currency=?3,method=?4,instructions=?5,qr=?6,version=version+1,updated_at=?7 WHERE seller=?1 AND version=?2",
            params![user,version,payment.currency,method,instructions,payment.qr,time]).storage()?
    } else if version == 0 {
        c.execute("INSERT INTO market_voucher_seller_payment(seller,currency,method,instructions,qr,version,updated_at) VALUES(?1,?2,?3,?4,?5,1,?6)",
            params![user,payment.currency,method,instructions,payment.qr,time]).storage()?
    } else {
        0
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
        c.execute("UPDATE market_voucher_listings SET currency=?2,price_minor=?3,method=?4,instructions=?5,qr=?6,version=version+1 WHERE id=?1",params![listing,payment.currency,stored,method,instructions,payment.qr]).storage()?;
        record(c, "listing", listing, "edit", Some(a), "payment", time)?;
    }
    // Receipts keep `delisted` (always 0 now) for clients that still read it.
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
/// The caller's unfrozen cards in `state`, as (id, face, listing).
fn own_cards(
    c: &Connection,
    a: &AuthSession,
    ids: &[String],
    state: &str,
) -> Result<Vec<(String, i64, Option<String>)>, AppError> {
    selection(ids)?;
    ids.iter()
        .map(|card| {
            c.query_row(
                "SELECT id,face_minor,listing_id FROM market_voucher_cards WHERE id=?1 AND holder=?2 AND state=?3 AND frozen=0",
                params![card, a.user_id, state],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .storage()?
            .ok_or_else(|| conflict("Inventory or terms changed; refresh and review"))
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
        cards::assign_code(c, vault, card)?;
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
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Operation {
    Paid,
    Cancel,
    Deliver,
    Dispute,
    Note,
    Late,
}
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Decision {
    Deliver,
    Return,
    FalsePayment,
    CloseLate,
    ClearRestriction,
}
pub(super) struct Order {
    pub(super) id: String,
    pub(super) buyer: String,
    pub(super) seller: String,
    state: String,
    version: i64,
    quantity: usize,
    deadline: String,
    created_at: String,
    late: Option<String>,
}
fn order(c: &Connection, id: &str) -> Result<Order, AppError> {
    c.query_row("SELECT id,buyer,seller,state,version,quantity,deadline,late_state,created_at FROM market_voucher_orders WHERE id=?1",params![id],|r|Ok(Order{id:r.get(0)?,buyer:r.get(1)?,seller:r.get(2)?,state:r.get(3)?,version:r.get(4)?,quantity:r.get::<_,i64>(5)? as usize,deadline:r.get(6)?,late:r.get(7)?,created_at:r.get(8)?})).optional().storage()?.ok_or_else(missing)
}
fn notice(c: &Connection, o: &Order, event: &str, time: &str) -> Result<(), AppError> {
    for (user, role) in [(&o.buyer, "buyer"), (&o.seller, "seller")] {
        enqueue_user_notification_tx(
            c,
            "buyer",
            user,
            "voucher_order_updated",
            "voucher_order",
            &o.id,
            &format!("voucher:{}:{}:{role}", o.id, o.version),
            json!({"orderId":o.id,"action":event,"status":o.state,"role":role,"version":o.version}),
            time,
        )?;
    }
    let opened = matches!(event, "disputed" | "late" | "escalated");
    if opened {
        for user in trust::independent_handlers_tx(c, &o.buyer, &o.seller)? {
            enqueue_user_notification_tx(
                c,
                "buyer",
                &user,
                "voucher_order_updated",
                "voucher_order",
                &o.id,
                &format!("voucher:{}:{}:handler:{user}", o.id, o.version),
                json!({"orderId":o.id,"action":event,"status":o.state,"role":"handler","version":o.version}),
                time,
            )?;
        }
    }
    let closes_case=matches!(event,"delivered"|"returned"|"falsePayment"|"lateClosed") &&
        c.query_row("SELECT EXISTS(SELECT 1 FROM market_voucher_events WHERE object_kind='order' AND object_id=?1 AND action IN('disputed','escalated','late'))",params![o.id],|r|r.get::<_,bool>(0)).storage()?;
    if opened || closes_case {
        crate::market_notifications::owner_signal_tx(
            c,
            "voucher_dispute",
            "voucher_order",
            &o.id,
            json!({"orderId":o.id,"action":event}),
            time,
            !opened,
        )?;
    }
    Ok(())
}
fn updated(
    c: &Connection,
    id: &str,
    event: &str,
    a: Option<&AuthSession>,
    note: &str,
    time: &str,
) -> Result<Value, AppError> {
    record(c, "order", id, event, a, note, time)?;
    notice(c, &order(c, id)?, event, time)?;
    Ok(json!({"id":id}))
}
pub(super) fn buy(
    c: &Connection,
    a: &AuthSession,
    listing: &str,
    version: i64,
    quantity: i64,
    price_minor: i64,
    ip: &str,
    time: &str,
) -> Result<Value, AppError> {
    if !(1..=MAX_BATCH as i64).contains(&quantity) {
        return Err(invalid("Invalid order quantity"));
    }
    let (seller,face,currency,bps):(String,i64,String,i64)=c.query_row("SELECT seller,face_minor,currency,multiplier_bps FROM market_voucher_listings WHERE id=?1 AND version=?2 AND active=1",params![listing,version],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().storage()?.ok_or_else(||conflict("Listing terms changed"))?;
    if seller == a.user_id {
        return Err(invalid("Choose another seller's listing"));
    }
    // The order locks the price computed now; it must be the one the buyer saw.
    let pricing = Pricing::load(c, time)?;
    let unit = pricing
        .unit(face, &currency, bps)
        .ok_or_else(|| conflict("The exchange rate is unavailable; try again later"))?;
    if unit != price_minor {
        return Err(conflict(
            "The price moved with the exchange rate; review the new price",
        ));
    }
    let effective = pricing.effective(bps);
    let rate = pricing.rate(&currency);
    let policy = seller_open(c, &seller, time)?;
    safe(c, &a.user_id)?;
    let minor = face * quantity;
    allow_outgoing(c, &seller, minor, time)?;
    crate::market_risk::require_incoming_tx(c, &a.user_id, units_from_minor(minor)?, time, true)?;
    trust::check_buyer_tx(c, &a.user_id, &seller, minor, time)?;
    let (seller_active,ip_active):(i64,i64)=c.query_row("SELECT COALESCE(SUM(seller=?1),0),COALESCE(SUM(created_ip=?2),0) FROM market_voucher_orders WHERE state IN('awaiting_payment','paid','disputed') AND (seller=?1 OR created_ip=?2)",params![seller,ip],|r|Ok((r.get(0)?,r.get(1)?))).storage()?;
    if seller_active >= 10 || ip_active >= 6 {
        return Err(conflict("Too many unfinished purchases"));
    }
    trust::record_attempt_tx(c, &a.user_id, ip, time)?;
    let oid = id();
    c.execute("INSERT INTO market_voucher_orders(id,listing_id,listing_version,seller,buyer,face_minor,quantity,price_minor,currency,method,instructions,qr,state,created_at,deadline,created_ip,multiplier_bps,fx_rate_micros)
       SELECT ?1,id,version,seller,?2,face_minor,?3,?8,currency,method,instructions,qr,'awaiting_payment',?4,?5,?7,?9,?10 FROM market_voucher_listings WHERE id=?6",params![oid,a.user_id,quantity,time,after(time,policy.payment_minutes)?,listing,ip,unit,effective,rate]).storage()?;
    changed(c.execute("INSERT INTO market_voucher_order_items(order_id,card_id) SELECT ?1,id FROM market_voucher_cards WHERE listing_id=?2 AND state='listed' AND frozen=0 ORDER BY id LIMIT ?3",params![oid,listing,quantity]).storage()?,quantity as usize)?;
    changed(c.execute("UPDATE market_voucher_cards SET state='locked',order_id=?1,version=version+1 WHERE id IN(SELECT card_id FROM market_voucher_order_items WHERE order_id=?1) AND state='listed' AND frozen=0",params![oid]).storage()?,quantity as usize)?;
    updated(c, &oid, "ordered", Some(a), "", time)
}
fn finish(c: &Connection, o: &Order, next: &str, time: &str) -> Result<(), AppError> {
    if audit::order_broken(c, &o.id)? {
        return Err(conflict("Order inventory needs reconciliation"));
    }
    if next == "delivered" {
        let ids = c
            .prepare("SELECT card_id FROM market_voucher_order_items WHERE order_id=?1")
            .storage()?
            .query_map(params![o.id], |r| r.get::<_, String>(0))
            .storage()?
            .collect::<crate::db::Result<Vec<_>>>()
            .storage()?;
        for id in ids {
            if audit::card_broken(c, &id)? {
                return Err(conflict("Card funding or custody needs reconciliation"));
            }
        }
        safe(c, &o.seller)?;
        safe(c, &o.buyer)?;
        verified(c, &o.buyer)?;
        changed(c.execute("UPDATE market_voucher_cards SET state='held',holder=?2,order_id=NULL,listing_id=NULL,version=version+1 WHERE order_id=?1 AND state='locked' AND holder=?3 AND frozen=0",params![o.id,o.buyer,o.seller]).storage()?,o.quantity)?;
    } else {
        changed(c.execute("UPDATE market_voucher_cards SET state=CASE WHEN (SELECT active FROM market_voucher_listings WHERE id=market_voucher_cards.listing_id)=1 THEN 'listed' ELSE 'held' END,
            listing_id=CASE WHEN (SELECT active FROM market_voucher_listings WHERE id=market_voucher_cards.listing_id)=1 THEN listing_id ELSE NULL END,order_id=NULL,version=version+1
            WHERE order_id=?1 AND state='locked' AND holder=?2",params![o.id,o.seller]).storage()?,o.quantity)?;
    }
    changed(c.execute("UPDATE market_voucher_orders SET state=?2,version=version+1,delivered_at=CASE WHEN ?2='delivered' THEN ?3 END WHERE id=?1 AND version=?4",params![o.id,next,time,o.version]).storage()?,1)
}
pub(super) fn act(
    c: &Connection,
    a: &AuthSession,
    id: &str,
    version: i64,
    op: Operation,
    note: Option<&str>,
    time: &str,
) -> Result<Value, AppError> {
    let o = order(c, id)?;
    let buyer = o.buyer == a.user_id;
    if !buyer && o.seller != a.user_id {
        return Err(missing());
    }
    if version != o.version {
        return Err(conflict("Order changed; review the current state"));
    }
    let text = if matches!(op, Operation::Note | Operation::Dispute | Operation::Late) {
        bounded(note.unwrap_or_default(), 800)?
    } else {
        ""
    };
    if op == Operation::Note {
        let recent:i64=c.query_row("SELECT COUNT(*) FROM market_voucher_events WHERE actor=?1 AND action='note' AND julianday(created_at)>julianday(?2)-1.0/24",params![a.user_id,time],|r|r.get(0)).storage()?;
        if recent >= 20 {
            return Err(AppError::TooManyRequests(
                "Too many order notes in one hour".into(),
            ));
        }
    }
    let event = match op {
        Operation::Paid
            if buyer
                && o.state == "awaiting_payment"
                && parse_time(time)? <= parse_time(&o.deadline)? + Duration::minutes(2) =>
        {
            c.execute("UPDATE market_voucher_orders SET state='paid',paid_at=?2,version=version+1 WHERE id=?1",params![id,time]).storage()?;
            "paid"
        }
        Operation::Cancel if buyer && o.state == "awaiting_payment" => {
            finish(c, &o, "cancelled", time)?;
            // Backing out right after locking is a change of mind, not an unpaid order.
            if parse_time(time)?
                > parse_time(&o.created_at)? + Duration::minutes(trust::FREE_CANCEL_MINUTES)
            {
                strike(c, &o, trust::UNPAID_STRIKE, None, "", time)?;
            }
            "cancelled"
        }
        Operation::Deliver if !buyer && matches!(o.state.as_str(), "paid" | "disputed") => {
            finish(c, &o, "delivered", time)?;
            "delivered"
        }
        Operation::Dispute if o.state == "paid" => {
            c.execute(
                "UPDATE market_voucher_orders SET state='disputed',version=version+1 WHERE id=?1",
                params![id],
            )
            .storage()?;
            "disputed"
        }
        Operation::Late
            if buyer && matches!(o.state.as_str(), "expired" | "cancelled") && o.late.is_none() =>
        {
            c.execute(
                "UPDATE market_voucher_orders SET late_state='open',version=version+1 WHERE id=?1",
                params![id],
            )
            .storage()?;
            "late"
        }
        Operation::Note
            if matches!(o.state.as_str(), "paid" | "disputed")
                || o.late.as_deref() == Some("open") =>
        {
            c.execute(
                "UPDATE market_voucher_orders SET version=version+1 WHERE id=?1",
                params![id],
            )
            .storage()?;
            "note"
        }
        _ => return Err(conflict("This action is unavailable for the current order")),
    };
    updated(c, id, event, Some(a), text, time)
}
fn strike(
    c: &Connection,
    o: &Order,
    kind: &str,
    actor: Option<&AuthSession>,
    reason: &str,
    time: &str,
) -> Result<(), AppError> {
    c.execute("INSERT OR IGNORE INTO market_financial_risk_events(id,kind,subject_id,object_id,details_json,created_at) VALUES(?1,?2,?3,?4,?5,?6)",params![id(),kind,o.buyer,o.id,json!({"actor":actor.map(|a|&a.user_id),"proofId":actor.and_then(|a|a.financial_proof_id.as_ref()),"evidence":reason}).to_string(),time]).storage()?;
    Ok(())
}
pub(super) fn restriction(c: &Connection, order: &str) -> Result<Option<String>, AppError> {
    c.query_row("SELECT e.id FROM market_financial_risk_events e WHERE e.kind=?2 AND e.object_id=?1 AND NOT EXISTS(SELECT 1 FROM market_financial_risk_events r WHERE r.kind=?3 AND r.object_id=e.id)",params![order,trust::FALSE_PAYMENT,trust::FALSE_PAYMENT_CLEARED],|r|r.get(0)).optional().storage()
}
pub(super) fn resolve(
    c: &Connection,
    a: &AuthSession,
    id: &str,
    version: i64,
    decision: Decision,
    reason: &str,
    time: &str,
) -> Result<Value, AppError> {
    let o = order(c, id)?;
    if o.buyer == a.user_id || o.seller == a.user_id {
        return Err(AppError::Forbidden(
            "An independent dispute handler is required".into(),
        ));
    }
    if o.version != version {
        return Err(conflict("Order changed; review the evidence"));
    }
    let reason = bounded(reason, 800)?;
    let event = if decision == Decision::CloseLate && o.late.as_deref() == Some("open") {
        c.execute(
            "UPDATE market_voucher_orders SET late_state='closed',version=version+1 WHERE id=?1",
            params![id],
        )
        .storage()?;
        "lateClosed"
    } else if o.state == "returned" && decision == Decision::ClearRestriction {
        let original = restriction(c, id)?
            .ok_or_else(|| conflict("There is no active restriction for this order"))?;
        c.execute("INSERT INTO market_financial_risk_events(id,kind,subject_id,object_id,details_json,created_at) VALUES(?1,?6,?2,?3,?4,?5)",params![super::id(),o.buyer,original,json!({"actor":a.user_id,"orderId":id,"evidence":reason,"proofId":a.financial_proof_id}).to_string(),time,trust::FALSE_PAYMENT_CLEARED]).storage()?;
        c.execute(
            "UPDATE market_voucher_orders SET version=version+1 WHERE id=?1",
            params![id],
        )
        .storage()?;
        "clearRestriction"
    } else if o.state == "disputed"
        && matches!(
            decision,
            Decision::Deliver | Decision::Return | Decision::FalsePayment
        )
    {
        let next = if decision == Decision::Deliver {
            "delivered"
        } else {
            "returned"
        };
        finish(c, &o, next, time)?;
        if decision == Decision::FalsePayment {
            strike(c, &o, trust::FALSE_PAYMENT, Some(a), reason, time)?;
            "falsePayment"
        } else {
            next
        }
    } else {
        return Err(conflict(
            "Only a disputed order or an open late-payment case can be resolved",
        ));
    };
    updated(c, id, event, Some(a), reason, time)
}
pub(super) fn expire_orders(c: &Connection, time: &str) -> Result<(), AppError> {
    let ids=c.prepare("SELECT id FROM market_voucher_orders o WHERE state='awaiting_payment' AND julianday(deadline)<julianday(?1)-2.0/1440 AND NOT EXISTS(SELECT 1 FROM market_finance_reconciliation_cases f WHERE f.status='open' AND f.code='voucher_order_mismatch' AND f.object_id=o.id) ORDER BY deadline LIMIT 100").storage()?.query_map(params![time],|r|r.get::<_,String>(0)).storage()?.collect::<crate::db::Result<Vec<_>>>().storage()?;
    for id in ids {
        if audit::order_broken(c, &id)? {
            crate::market_reconcile::case_tx(
                c,
                "voucher_order_mismatch",
                "voucher_order",
                &id,
                time,
            )?;
            continue;
        }
        let o = order(c, &id)?;
        finish(c, &o, "expired", time)?;
        strike(c, &o, trust::UNPAID_STRIKE, None, "", time)?;
        updated(c, &id, "expired", None, "", time)?;
    }
    // A missing seller cannot release cards or forfeit the buyer's claim.
    let overdue=c.prepare("SELECT id FROM market_voucher_orders WHERE state='paid' AND julianday(paid_at)<=julianday(?1)-1 ORDER BY paid_at LIMIT 100").storage()?.query_map(params![time],|r|r.get::<_,String>(0)).storage()?.collect::<crate::db::Result<Vec<_>>>().storage()?;
    for id in overdue {
        c.execute("UPDATE market_voucher_orders SET state='disputed',version=version+1 WHERE id=?1 AND state='paid'",params![id]).storage()?;
        updated(c, &id, "escalated", None, "", time)?;
    }
    Ok(())
}
