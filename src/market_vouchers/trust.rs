//! Who may trade and who may adjudicate: dispute-handler grants, seller
//! suspensions and progressive buyer limits. These rules began in the retired
//! C2C market; migration 0142 moved their state into voucher-owned tables.
use super::*;
use axum::http::StatusCode;

/// Risk-event kinds. The `c2c_` names are historical data identifiers kept
/// so older strikes keep counting; `market_financial_risk_events` is immutable.
pub(super) const UNPAID_STRIKE: &str = "c2c_unpaid";
pub(super) const FALSE_PAYMENT: &str = "c2c_false_payment";
pub(super) const FALSE_PAYMENT_CLEARED: &str = "c2c_false_payment_cleared";

/// Open orders that still reserve a buyer's exposure or a seller's custody.
const OPEN: &str = "('awaiting_payment','paid','disputed')";

fn problem(code: &'static str, message: &str) -> AppError {
    AppError::Coded {
        status: StatusCode::CONFLICT,
        code,
        message: message.into(),
        details: json!({}),
    }
}
fn audit(
    c: &Connection,
    actor: &str,
    action: &str,
    kind: &str,
    id: &str,
    reason: &str,
    time: &str,
) -> Result<(), AppError> {
    c.execute("INSERT INTO market_finance_audit_events(id,actor_user_id,action,object_kind,object_id,reason_code,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7)",
        params![Uuid::new_v4().to_string(),actor,action,kind,id,reason,time]).storage()?;
    Ok(())
}

pub(crate) fn dispute_handler_tx(c: &Connection, user: &str) -> Result<bool, AppError> {
    c.query_row("SELECT EXISTS(SELECT 1 FROM market_voucher_dispute_handlers h JOIN users u ON u.id=h.user_id WHERE h.user_id=?1 AND h.enabled=1 AND u.status='active' AND u.email_verified_at IS NOT NULL)",params![user],|r|r.get(0)).storage()
}
/// Enabled handlers who are not a party to the order.
pub(super) fn independent_handlers_tx(
    c: &Connection,
    buyer: &str,
    seller: &str,
) -> Result<Vec<String>, AppError> {
    c.prepare("SELECT h.user_id FROM market_voucher_dispute_handlers h JOIN users u ON u.id=h.user_id WHERE h.enabled=1 AND u.status='active' AND u.email_verified_at IS NOT NULL AND h.user_id NOT IN (?1,?2)").storage()?
        .query_map(params![buyer, seller], |r| r.get::<_, String>(0)).storage()?
        .collect::<crate::db::Result<Vec<_>>>().storage()
}
/// The Owner delegates dispute decisions to another administrator; the grant
/// carries no other finance authority. `version` is 0 for a first grant.
pub(super) fn set_dispute_handler_tx(
    c: &Connection,
    actor: &str,
    email: &str,
    version: i64,
    enabled: bool,
    time: &str,
) -> Result<Value, AppError> {
    let user: String = c
        .query_row(
            "SELECT id FROM users WHERE email_normalized=?1",
            params![email],
            |r| r.get(0),
        )
        .optional()
        .storage()?
        .ok_or_else(|| AppError::NotFound("The administrator must sign in first".into()))?;
    if user == actor {
        return Err(AppError::Forbidden(
            "Delegate disputes to an independent administrator".into(),
        ));
    }
    if enabled {
        verified(c, &user)?;
    }
    let prior: Option<i64> = c
        .query_row(
            "SELECT version FROM market_voucher_dispute_handlers WHERE user_id=?1",
            params![user],
            |r| r.get(0),
        )
        .optional()
        .storage()?;
    if prior.unwrap_or(0) != version {
        return Err(conflict("Dispute grant changed; reload"));
    }
    c.execute("INSERT INTO market_voucher_dispute_handlers(user_id,version,enabled,granted_by,updated_at) VALUES(?1,1,?2,?3,?4) ON CONFLICT(user_id) DO UPDATE SET version=version+1,enabled=excluded.enabled,granted_by=excluded.granted_by,updated_at=excluded.updated_at",params![user,enabled,actor,time]).storage()?;
    let action = if enabled {
        "grant_voucher_dispute"
    } else {
        "revoke_voucher_dispute"
    };
    audit(
        c,
        actor,
        action,
        "voucher_dispute_handler",
        &user,
        "voucher_disputes_only_no_general_finance_authority",
        time,
    )?;
    Ok(json!({"id": user}))
}

pub(super) fn seller_suspended_tx(c: &Connection, user: &str) -> Result<bool, AppError> {
    c.query_row(
        "SELECT EXISTS(SELECT 1 FROM market_voucher_seller_suspensions WHERE user_id=?1 AND suspended=1)",
        params![user],
        |r| r.get(0),
    )
    .storage()
}
/// Suspending stops new listings and sales; open orders still finish so no
/// buyer loses a paid claim. `version` is 0 when the seller has no row yet.
pub(super) fn set_suspension_tx(
    c: &Connection,
    actor: &str,
    user: &str,
    version: i64,
    suspended: bool,
    reason: &str,
    time: &str,
) -> Result<Value, AppError> {
    let reason = bounded(reason, 500)?;
    let known: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM users WHERE id=?1)",
            params![user],
            |r| r.get(0),
        )
        .storage()?;
    if !known {
        return Err(missing());
    }
    let count = if version == 0 {
        c.execute("INSERT INTO market_voucher_seller_suspensions(user_id,version,suspended,reason,updated_by,updated_at) VALUES(?1,1,?2,?3,?4,?5) ON CONFLICT(user_id) DO NOTHING",params![user,suspended,reason,actor,time]).storage()?
    } else {
        c.execute("UPDATE market_voucher_seller_suspensions SET version=version+1,suspended=?3,reason=?4,updated_by=?5,updated_at=?6 WHERE user_id=?1 AND version=?2",params![user,version,suspended,reason,actor,time]).storage()?
    };
    if count != 1 {
        return Err(conflict("Seller changed; reload"));
    }
    let action = if suspended { "suspend" } else { "unsuspend" };
    audit(c, actor, action, "voucher_seller", user, &reason, time)?;
    crate::market_notifications::enqueue_user_notification_tx(
        c,
        "buyer",
        user,
        "voucher_seller_changed",
        "voucher_seller",
        user,
        &format!("voucher-suspension:{user}:{}", version + 1),
        // The admin's reason stays internal; the seller only learns the new state.
        json!({ "suspended": suspended }),
        time,
    )?;
    Ok(json!({"id": user}))
}

/// Unpaid strikes within 24 hours that stop new purchases, and for how long
/// from the strike that reached the limit.
pub(super) const UNPAID_LIMIT: i64 = 5;
pub(super) const UNPAID_COOLDOWN_HOURS: i64 = 3;
/// A buyer who cancels this soon after ordering (a wrong face value, a price
/// they did not expect) has not left an order unpaid; no strike.
pub(super) const FREE_CANCEL_MINUTES: i64 = 5;

enum Restriction {
    FalsePayment,
    Unpaid { until: String },
}

/// An unresolved false-payment decision stops new purchases until it is
/// corrected. Reaching the unpaid limit within 24 hours stops them for the
/// cooldown, counted from the strike that reached it.
fn restricted_tx(c: &Connection, user: &str, time: &str) -> Result<Option<Restriction>, AppError> {
    let false_payment: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM market_financial_risk_events e WHERE e.kind=?2 AND e.subject_id=?1
                AND NOT EXISTS(SELECT 1 FROM market_financial_risk_events r WHERE r.kind=?3 AND r.subject_id=e.subject_id AND r.object_id=e.id))",
            params![user, FALSE_PAYMENT, FALSE_PAYMENT_CLEARED],
            |r| r.get(0),
        )
        .storage()?;
    if false_payment {
        return Ok(Some(Restriction::FalsePayment));
    }
    let latest: Option<String> = c
        .query_row(
            "SELECT e.created_at FROM market_financial_risk_events e
             WHERE e.subject_id=?1 AND e.kind=?3
               AND julianday(e.created_at)>julianday(?2)-?4/24.0
               AND julianday(e.created_at)<=julianday(?2)
               AND (SELECT COUNT(*) FROM market_financial_risk_events s
                    WHERE s.subject_id=e.subject_id AND s.kind=e.kind
                      AND julianday(s.created_at)>julianday(e.created_at)-1
                      AND julianday(s.created_at)<=julianday(e.created_at))>=?5
             ORDER BY julianday(e.created_at) DESC LIMIT 1",
            params![
                user,
                time,
                UNPAID_STRIKE,
                UNPAID_COOLDOWN_HOURS,
                UNPAID_LIMIT
            ],
            |r| r.get(0),
        )
        .optional()
        .storage()?;
    latest
        .map(|at| {
            Ok(Restriction::Unpaid {
                until: (parse_time(&at)? + Duration::hours(UNPAID_COOLDOWN_HOURS)).to_rfc3339(),
            })
        })
        .transpose()
}
/// Per-order cap and concurrent order slots, earned through redeemed purchases
/// from several sellers on an account of some age.
fn tier(age_days: f64, volume_minor: i64, trades: i64, peers: i64) -> (i64, i64) {
    if age_days >= 30.0 && volume_minor >= 200_000 && trades >= 10 && peers >= 3 {
        (500_000, 2)
    } else if age_days >= 7.0 && volume_minor >= 50_000 && trades >= 3 && peers >= 2 {
        (50_000, 2)
    } else {
        (10_000, 1)
    }
}
/// An order reserves the buyer's exposure before payment. A new buyer's open
/// orders also count against the seller's bounded new-buyer exposure.
pub(super) fn check_buyer_tx(
    c: &Connection,
    user: &str,
    seller: &str,
    minor: i64,
    time: &str,
) -> Result<(), AppError> {
    match restricted_tx(c, user, time)? {
        Some(Restriction::FalsePayment) => {
            return Err(AppError::coded_conflict(
                "VOUCHER_BUYER_RESTRICTED",
                "New purchases are restricted after a verified false payment",
                json!({ "reason": "falsePayment" }),
            ));
        }
        Some(Restriction::Unpaid { until }) => {
            return Err(AppError::coded_conflict(
                "VOUCHER_BUYER_RESTRICTED",
                "New purchases are paused after too many unpaid orders",
                json!({ "reason": "unpaid", "limit": UNPAID_LIMIT, "until": until }),
            ));
        }
        None => {}
    }
    let (age,trades,peers,volume):(f64,i64,i64,i64)=c.query_row("SELECT MAX(0,COALESCE(julianday(?2)-julianday(u.created_at),0)),COUNT(DISTINCT p.order_id),COUNT(DISTINCT p.seller),COALESCE(SUM(p.minor),0)
        FROM users u LEFT JOIN market_voucher_redeemed_purchases p ON p.buyer=u.id WHERE u.id=?1 GROUP BY u.id",params![user,time],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().storage()?.unwrap_or((0.0,0,0,0));
    let (cap, slots) = tier(age, volume, trades, peers);
    let (count,exposure):(i64,i64)=c.query_row(&format!("SELECT COUNT(*),COALESCE(SUM(face_minor*quantity),0) FROM market_voucher_orders WHERE buyer=?1 AND state IN {OPEN}"),params![user],|r|Ok((r.get(0)?,r.get(1)?))).storage()?;
    if minor > cap || count >= slots || exposure.saturating_add(minor) > cap * slots {
        return Err(problem(
            "VOUCHER_ORDER_LIMIT",
            "Purchase exceeds the account's available order limit",
        ));
    }
    if slots == 1 {
        let (new_count,new_minor):(i64,i64)=c.query_row(&format!("SELECT COUNT(*),COALESCE(SUM(o.face_minor*o.quantity),0) FROM market_voucher_orders o WHERE o.seller=?1 AND o.state IN {OPEN} AND NOT EXISTS(
            SELECT 1 FROM users u WHERE u.id=o.buyer AND julianday(?2)-julianday(u.created_at)>=7 AND
            EXISTS(SELECT 1 FROM market_voucher_redeemed_purchases p WHERE p.buyer=u.id GROUP BY p.buyer HAVING SUM(p.minor)>=50000 AND COUNT(DISTINCT p.order_id)>=3 AND COUNT(DISTINCT p.seller)>=2))"),params![seller,time],|r|Ok((r.get(0)?,r.get(1)?))).storage()?;
        let posted = wallet_snapshot_tx(c, seller)?.posted_units;
        let max = (crate::market_common::floor_minor_units(posted) / 4).clamp(10_000, 100_000);
        if new_count >= 3 || new_minor.saturating_add(minor) > max {
            return Err(problem(
                "VOUCHER_NEW_BUYER_EXPOSURE",
                "Seller's pending reservations for new buyers are full",
            ));
        }
    }
    Ok(())
}
/// Purchase attempts per account or IP in the last hour, recorded on success.
pub(super) fn record_attempt_tx(
    c: &Connection,
    user: &str,
    ip: &str,
    time: &str,
) -> Result<(), AppError> {
    let count:i64=c.query_row("SELECT COUNT(*) FROM market_voucher_attempts WHERE (user_id=?1 OR ip=?2) AND julianday(created_at)>=julianday(?3)-1.0/24",params![user,ip,time],|r|r.get(0)).storage()?;
    if count >= 10 {
        return Err(AppError::TooManyRequests(
            "Too many purchase attempts".into(),
        ));
    }
    c.execute(
        "INSERT INTO market_voucher_attempts(id,user_id,ip,created_at) VALUES(?1,?2,?3,?4)",
        params![id(), user, ip, time],
    )
    .storage()?;
    Ok(())
}
/// Attempts only matter for an hour; keep a day for investigation.
pub(super) fn prune_attempts_tx(c: &Connection, time: &str) -> Result<(), AppError> {
    c.execute(
        "DELETE FROM market_voucher_attempts WHERE julianday(created_at)<julianday(?1)-1",
        params![time],
    )
    .storage()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::tier;
    #[test]
    fn tiers_need_age_volume_trades_and_distinct_sellers() {
        assert_eq!(tier(0.0, 0, 0, 0), (10_000, 1));
        assert_eq!(tier(7.0, 50_000, 3, 2), (50_000, 2));
        assert_eq!(tier(7.0, 50_000, 3, 1), (10_000, 1));
        assert_eq!(tier(30.0, 200_000, 10, 3), (500_000, 2));
        assert_eq!(tier(29.0, 200_000, 10, 3), (50_000, 2));
    }
}
