use super::*;
use crate::db::Params;

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Query {
    pub view: String,
    pub id: String,
    before: String,
    search: String,
    /// `orders` only: "buyer" or "seller" keeps one side of the caller's orders.
    role: String,
    /// `cards` only: one face value (minor units); 0 is all.
    face: i64,
    /// `cards` only: "" is the caller's current cards (unused, listed and
    /// reserved); otherwise one of `CARD_STATES`.
    state: String,
}
/// "held" and "listed" leave frozen cards out; "frozen" is the caller's frozen
/// unused or listed cards; "spent" is "redeemed" and "exported" together (the
/// buyer's history under "My cards").
const CARD_STATES: [&str; 7] = [
    "held", "listed", "locked", "frozen", "redeemed", "exported", "spent",
];
fn json_rows<P: Params>(c: &Connection, sql: &str, args: P) -> Result<Vec<Value>, AppError> {
    let rows = c
        .prepare(sql)
        .storage()?
        .query_map(args, |r| r.get::<_, String>(0))
        .storage()?
        .collect::<crate::db::Result<Vec<_>>>()
        .storage()?;
    rows.into_iter()
        .map(|row| {
            serde_json::from_str(&row)
                .map_err(|_| AppError::Internal("Invalid voucher projection".into()))
        })
        .collect()
}
fn page(items: Vec<Value>) -> Value {
    page_by(items, "id")
}
fn page_by(mut items: Vec<Value>, key: &str) -> Value {
    let more = items.len() > 50;
    items.truncate(50);
    let next = if more {
        items.last().and_then(|v| v[key].as_str())
    } else {
        None
    };
    json!({"items":items,"next":next})
}

pub(super) fn saved_receipt(
    conn: &Connection,
    actor: &str,
    key: &str,
) -> Result<Option<(String, Value)>, AppError> {
    conn.query_row(
        "SELECT r.fingerprint, r.object_id, COALESCE(v.face_minor, CAST(b.note AS INTEGER)), CAST(p.note AS INTEGER)
         FROM market_voucher_receipts r
         LEFT JOIN market_voucher_events e ON e.proof_id=r.proof_id
            AND e.object_kind='card' AND e.object_id=r.object_id AND e.action='redeem' AND e.actor=r.actor
         LEFT JOIN market_voucher_cards v ON v.id=e.object_id AND v.redeemed_by=r.actor
         LEFT JOIN market_voucher_events b ON b.proof_id=r.proof_id
            AND b.object_kind='redemption' AND b.object_id=r.object_id AND b.action='redeem' AND b.actor=r.actor
         LEFT JOIN market_voucher_events p ON p.proof_id=r.proof_id
            AND p.object_kind='payment' AND p.object_id=r.object_id AND p.action='save' AND p.actor=r.actor
         WHERE r.actor=?1 AND r.request_key=?2",
        params![actor, key],
        |row| {
            let mut receipt = json!({"id": row.get::<_, String>(1)?, "replayed": true});
            if let Some(credited) = row.get::<_, Option<i64>>(2)? {
                receipt["creditedMinor"] = json!(credited);
            }
            if let Some(delisted) = row.get::<_, Option<i64>>(3)? {
                receipt["delisted"] = json!(delisted);
            }
            Ok((row.get(0)?, receipt))
        },
    ).optional().storage()
}
const CARD_FIELDS: &str = "'id',v.id,'batchId',v.batch_id,'faceMinor',v.face_minor,'state',v.state,'version',v.version,'frozen',v.frozen,'listingId',v.listing_id,'orderId',v.order_id,'exportId',v.export_id";
const ORDER_FIELDS: &str = "'id',o.id,'faceMinor',o.face_minor,'quantity',o.quantity,'priceMinor',o.price_minor,'currency',o.currency,'multiplierBps',o.multiplier_bps,'fxRateMicros',o.fx_rate_micros,'method',o.method,'state',o.state,'deadline',o.deadline,'createdAt',o.created_at,'version',o.version,'lateState',o.late_state,'role',CASE WHEN o.buyer=?1 THEN 'buyer' WHEN o.seller=?1 THEN 'seller' ELSE 'handler' END";
/// New orders need wallet outflows open; pausing transfers is the voucher
/// market's emergency stop.
fn market_open(w: &WalletPolicy) -> bool {
    w.transfers_enabled && !w.transfers_paused
}

/// Which listings `listing_rows` reads: a page before a cursor, optionally of
/// one face value (0 is all), or one listing by ID.
#[derive(Clone, Copy)]
enum Scope<'a> {
    Page { before: &'a str, face: i64 },
    One(&'a str),
}

/// Active listings. `own` lists the caller's own listings, stock or not, each
/// with `hiddenReason` saying why buyers cannot see it (null when they can).
/// Otherwise the market: listings with stock from eligible sellers, the
/// caller's own included and marked `mine`. Sellers are shown only as a stable
/// hashed tag. `face` (minor units) filters one denomination; 0 is all.
/// `priceMinor` is the unit price now (face x live rate x multiplier); CNY
/// listings leave the market while the rate is stale (`hiddenReason` "rate",
/// `priceMinor` null on the seller's own view). On the market each listing
/// also says whether one card can be bought now (`purchasable`): false while
/// the seller's account is under a finance hold or one card would not fit the
/// seller's wallet outflow limits. The limits themselves stay private.
fn listing_rows(
    c: &Connection,
    pricing: &Pricing,
    wallet: &WalletPolicy,
    user: &str,
    own: bool,
    scope: Scope<'_>,
    time: &str,
) -> Result<Vec<Value>, AppError> {
    // `?2` is the cursor, or the one listing ID; `?5` the face value (0 all).
    let (filter, cursor, face) = match scope {
        Scope::Page { before, face: 0 } => ("l.id<?2 AND ?5=0", before, 0),
        Scope::Page { before, face } => ("l.id<?2 AND l.face_minor=?5", before, face),
        Scope::One(id) => ("l.id=?2 AND ?5=0", id, 0),
    };
    let overdue = overdue_sql("l.seller", "?4");
    let mut rows = json_rows(
        c,
        &format!("WITH inventory AS (SELECT l.*,
            (SELECT COUNT(*) FROM market_voucher_cards v WHERE v.listing_id=l.id AND v.state='listed' AND v.frozen=0) AS stock,
            CASE WHEN NOT EXISTS(SELECT 1 FROM users u WHERE u.id=l.seller AND u.status='active' AND u.email_verified_at IS NOT NULL) THEN 'unverified'
                 WHEN EXISTS(SELECT 1 FROM market_voucher_seller_suspensions s WHERE s.user_id=l.seller AND s.suspended=1) THEN 'suspended'
                 WHEN {overdue} THEN 'overdue' END AS seller_hidden
          FROM market_voucher_listings l WHERE {filter} AND l.active=1 AND (NOT ?3 OR l.seller=?1))
         SELECT json_object('id',id,'faceMinor',face_minor,'multiplierBps',multiplier_bps,'currency',currency,'method',method,'stock',stock,'version',version,'sellerTag',seller,
            'mine',json(CASE WHEN seller=?1 THEN 'true' ELSE 'false' END),
            'hiddenReason',COALESCE(seller_hidden,CASE WHEN currency='CNY' AND NOT ?6 THEN 'rate' WHEN stock=0 THEN 'empty' END))
         FROM inventory WHERE ?3 OR (seller_hidden IS NULL AND stock>0 AND (currency!='CNY' OR ?6)) ORDER BY id DESC LIMIT 51"),
        params![user, cursor, own, time, face, pricing.rate_micros.is_some()],
    )?;
    // Per seller: (no finance hold, daily outflow budget left in money units).
    let mut sellers = std::collections::HashMap::<String, (bool, i64)>::new();
    for row in &mut rows {
        let face = row["faceMinor"].as_i64().ok_or_else(missing)?;
        let bps = row["multiplierBps"].as_i64().ok_or_else(missing)?;
        let currency = row["currency"].as_str().ok_or_else(missing)?;
        row["priceMinor"] = json!(pricing.unit(face, currency, bps));
        // The multiplier it sells at, when the Owner's range moved past it.
        row["effectiveBps"] = json!(pricing.effective(bps));
        let seller = row["sellerTag"].as_str().ok_or_else(missing)?.to_owned();
        if !own {
            let purchasable = market_open(wallet) && {
                let (safe, remaining) = match sellers.get(&seller) {
                    Some(&known) => known,
                    None => {
                        let known = (
                            unheld(c, &seller)?,
                            outflow_remaining(c, wallet, &seller, time)?,
                        );
                        sellers.insert(seller.clone(), known);
                        known
                    }
                };
                safe && outflow_fits(wallet, face, remaining)?
            };
            row["purchasable"] = json!(purchasable);
        }
        row["sellerTag"] = json!(digest(format!("voucher-seller:{seller}"))[..12].to_uppercase());
    }
    Ok(rows)
}

/// Whether `user` is free of a finance hold (other errors still fail).
fn unheld(c: &Connection, user: &str) -> Result<bool, AppError> {
    match safe(c, user) {
        Ok(()) => Ok(true),
        Err(err) if crate::market_reconcile::is_finance_hold(&err) => Ok(false),
        Err(err) => Err(err),
    }
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct PublicQuery {
    before: String,
    face: i64,
    /// One listing by ID (a shared link); `before` and `face` are ignored.
    /// Empty items when it is not on the market.
    id: String,
}

/// The market as anyone sees it, signed in or not: whether new orders are
/// open, the payment window, and eligible listings. A signed-in caller's own
/// listings appear marked `mine`, exactly as buyers see them.
/// Payment accounts and QR codes stay on the order, never here.
pub(super) fn public_listings(
    c: &Connection,
    user: Option<&str>,
    q: &PublicQuery,
    time: &str,
) -> Result<Value, AppError> {
    if q.before.len() > 100 || q.id.len() > 100 || (q.face != 0 && !FACES.contains(&q.face)) {
        return Err(invalid("Invalid voucher query"));
    }
    let terms = policy(c)?;
    let pricing = Pricing::with_policy(c, &terms, time)?;
    let wallet = crate::market_wallet_policy::policy_tx(c)?;
    let open = market_open(&wallet);
    let mut out = if open {
        let scope = if !q.id.is_empty() {
            Scope::One(&q.id)
        } else {
            Scope::Page {
                before: if q.before.is_empty() { "~" } else { &q.before },
                face: q.face,
            }
        };
        page(listing_rows(
            c,
            &pricing,
            &wallet,
            user.unwrap_or(""),
            false,
            scope,
            time,
        )?)
    } else {
        page(vec![])
    };
    // `sellerTag` is an unkeyed digest of the user ID. Signed-in buyers already
    // see it on the private view; anonymous visitors get no seller alias.
    if user.is_none()
        && let Some(items) = out["items"].as_array_mut()
    {
        for item in items {
            item["sellerTag"] = json!("");
        }
    }
    out["trading"] = json!(open);
    out["paymentMinutes"] = json!(terms.payment_minutes);
    out["pricing"] = pricing_json(&pricing);
    Ok(out)
}

/// The caller's cards, one by one, newest first. A card is the caller's while
/// they hold it, after they redeemed it, after another account redeemed it
/// from them, or while a code they exported before on-site codes is unused.
/// Codes never appear here: `hasCode` says one can be shown (unused cards
/// only, through `revealCodes`). `sourceOrderId` is the delivered order the
/// caller bought the card in. `search` narrows to one order the caller
/// bought, with its used cards too. The first page adds `summary`, per face
/// value, of the cards the caller holds now.
fn own_cards(
    c: &Connection,
    user: &str,
    q: &Query,
    before: &str,
    time: &str,
) -> Result<Value, AppError> {
    if (q.face != 0 && !FACES.contains(&q.face))
        || !(q.state.is_empty() || CARD_STATES.contains(&q.state.as_str()))
    {
        return Err(invalid("Invalid voucher query"));
    }
    let pricing = Pricing::load(c, time)?;
    let sql = format!(
        "SELECT json_object({CARD_FIELDS},'issuedAt',b.created_at,'hasCode',json(CASE WHEN v.holder=?1 AND v.state='held' AND v.code_cipher IS NOT NULL THEN 'true' ELSE 'false' END),
            'revealedAt',v.code_revealed_at,'redeemedAt',v.redeemed_at,
            'redeemedByOther',json(CASE WHEN v.state='redeemed' AND v.redeemed_from=?1 AND v.redeemed_by!=?1 THEN 'true' ELSE 'false' END),
            'multiplierBps',l.multiplier_bps,'currency',l.currency,
            'sourceOrderId',(SELECT o.id FROM market_voucher_order_items i JOIN market_voucher_orders o ON o.id=i.order_id
                WHERE i.card_id=v.id AND o.buyer=?1 AND o.state='delivered' ORDER BY o.id DESC LIMIT 1))
         FROM market_voucher_cards v JOIN market_voucher_batches b ON b.id=v.batch_id
         LEFT JOIN market_voucher_listings l ON l.id=v.listing_id AND v.state IN('listed','locked')
         WHERE v.id<?2 AND (?3=0 OR v.face_minor=?3)
            AND (?5='' OR EXISTS(SELECT 1 FROM market_voucher_order_items i JOIN market_voucher_orders o ON o.id=i.order_id
                WHERE i.order_id=?5 AND i.card_id=v.id AND o.buyer=?1))
            AND CASE ?4
            WHEN '' THEN CASE WHEN ?5='' THEN v.holder=?1 AND v.state IN('held','listed','locked')
                ELSE v.holder=?1 OR v.redeemed_by=?1 OR v.redeemed_from=?1 END
            WHEN 'redeemed' THEN v.state='redeemed' AND (v.redeemed_by=?1 OR v.redeemed_from=?1)
            WHEN 'exported' THEN v.state='exported' AND EXISTS(SELECT 1 FROM market_voucher_exports x WHERE x.id=v.export_id AND x.holder=?1)
            WHEN 'spent' THEN (v.state='redeemed' AND (v.redeemed_by=?1 OR v.redeemed_from=?1))
                OR (v.state='exported' AND EXISTS(SELECT 1 FROM market_voucher_exports x WHERE x.id=v.export_id AND x.holder=?1))
            WHEN 'frozen' THEN v.holder=?1 AND v.frozen=1 AND v.state IN('held','listed')
            ELSE v.holder=?1 AND v.state=?4 AND (?4='locked' OR v.frozen=0) END
         ORDER BY v.id DESC LIMIT 51"
    );
    let mut rows = json_rows(c, &sql, params![user, before, q.face, q.state, q.search])?;
    for row in &mut rows {
        let (Some(face), Some(bps), Some(currency)) = (
            row["faceMinor"].as_i64(),
            row["multiplierBps"].as_i64(),
            row["currency"].as_str(),
        ) else {
            continue;
        };
        row["priceMinor"] = json!(pricing.unit(face, currency, bps));
        row["effectiveBps"] = json!(pricing.effective(bps));
    }
    let mut out = page(rows);
    if before == "~" {
        out["summary"] = json!(json_rows(
            c,
            "SELECT json_object('faceMinor',face_minor,'held',SUM(state='held' AND frozen=0),'listed',SUM(state='listed' AND frozen=0),
                'locked',SUM(state='locked'),'frozen',SUM(frozen=1 AND state IN('held','listed')))
             FROM market_voucher_cards WHERE holder=?1 AND state IN('held','listed','locked') GROUP BY face_minor ORDER BY face_minor",
            params![user],
        )?);
    }
    Ok(out)
}

/// What prices are made of now: the Owner's multiplier range and the verified
/// USD/CNY rate (null while it is stale, when CNY listings are off sale).
fn pricing_json(p: &Pricing) -> Value {
    json!({"minMultiplierBps": p.min_bps, "maxMultiplierBps": p.max_bps, "usdCnyRateMicros": p.rate_micros})
}

pub(super) fn get(
    c: &Connection,
    a: &AuthSession,
    q: &Query,
    admin: bool,
    admins: &std::collections::HashSet<String>,
    time: &str,
) -> Result<Value, AppError> {
    if q.id.len() > 128
        || q.search.len() > 100
        || q.before.len() > 100
        || !matches!(q.role.as_str(), "" | "buyer" | "seller")
    {
        return Err(invalid("Invalid voucher query"));
    }
    let before = if q.before.is_empty() { "~" } else { &q.before };
    let user = &a.user_id;
    match q.view.as_str() {
        "" | "policy" => {
            let w = crate::market_wallet_policy::policy_tx(c)?;
            let p = policy(c)?;
            let pricing = Pricing::with_policy(c, &p, time)?;
            Ok(
                json!({"remainingIssueMinor":cards::remaining_issue_minor(c,user,&p)?,"policy":p,"mintableUnits":mintable(c,user,time)?.to_string(),"facesMinor":FACES,
            "outflowsOpen":market_open(&w),"pricing":pricing_json(&pricing)}),
            )
        }
        "receipt" => saved_receipt(c, user, &q.id)?
            .map(|(_, receipt)| receipt)
            .ok_or_else(missing),
        "cards" if admin => {
            let sql = format!(
                "SELECT json_object({CARD_FIELDS}) FROM market_voucher_cards v WHERE v.id<?1 AND (?2='' OR v.id=?2 OR v.batch_id=?2 OR EXISTS(SELECT 1 FROM market_voucher_export_items x WHERE x.export_id=?2 AND x.card_id=v.id) OR EXISTS(SELECT 1 FROM market_voucher_order_items i WHERE i.order_id=?2 AND i.card_id=v.id)) ORDER BY v.id DESC LIMIT 51"
            );
            Ok(page(json_rows(c, &sql, params![before, q.search])?))
        }
        "cards" => own_cards(c, user, q, before, time),
        "exports" => Ok(page(json_rows(
            c,
            "SELECT json_object('id',id,'state',state,'quantity',quantity,'totalMinor',total_minor,'expiresAt',expires_at,'createdAt',created_at,'activatedAt',activated_at,
                'faces',(SELECT json_group_array(json_object('faceMinor',f.face_minor,'quantity',f.n)) FROM (SELECT v.face_minor,COUNT(*) AS n FROM market_voucher_export_items i JOIN market_voucher_cards v ON v.id=i.card_id WHERE i.export_id=x.id GROUP BY v.face_minor ORDER BY v.face_minor) f)) FROM market_voucher_exports x WHERE holder=?1 AND id<?2 ORDER BY id DESC LIMIT 51",
            params![user, before],
        )?)),
        "paymentProfile" => Ok(json!({"payment": json_rows(
            c,
            "SELECT json_object('currency',currency,'method',method,'instructions',instructions,'qr',qr,'version',version,'updatedAt',updated_at) FROM market_voucher_seller_payment WHERE seller=?1",
            params![user],
        )?.into_iter().next()})),
        "listings" | "myListings" => {
            let own = q.view == "myListings";
            let wallet = crate::market_wallet_policy::policy_tx(c)?;
            let open = market_open(&wallet);
            if !own && !open {
                return Ok(page(vec![]));
            }
            let pricing = Pricing::load(c, time)?;
            let scope = Scope::Page { before, face: 0 };
            let mut rows = listing_rows(c, &pricing, &wallet, user, own, scope, time)?;
            // A paused market hides every listing; the seller's own problems come first.
            if !open {
                for row in &mut rows {
                    if row["hiddenReason"].is_null() {
                        row["hiddenReason"] = json!("closed");
                    }
                }
            }
            Ok(page(rows))
        }
        "listing" => {
            let row = json_rows(
                c,
                "SELECT json_object('id',id,'version',version,'faceMinor',face_minor,'multiplierBps',multiplier_bps,'currency',currency,'method',method,'instructions',instructions,'qr',qr) FROM market_voucher_listings WHERE id=?1 AND seller=?2",
                params![q.id, user],
            )?;
            row.into_iter().next().ok_or_else(missing)
        }
        "orders" | "cases" => {
            let access = if admin {
                "1=1"
            } else {
                "(o.buyer=?1 OR o.seller=?1)"
            };
            let access = if q.view == "cases" && admin {
                HANDLER_CASE
            } else {
                access
            };
            Ok(page(json_rows(
                c,
                &format!(
                    "SELECT json_object({ORDER_FIELDS}) FROM market_voucher_orders o WHERE {access} AND o.id<?2 AND (?3='' OR o.id=?3 OR o.listing_id=?3 OR EXISTS(SELECT 1 FROM market_voucher_order_items i WHERE i.order_id=o.id AND i.card_id=?3)) AND (?4='' OR (?4='buyer' AND o.buyer=?1) OR (?4='seller' AND o.seller=?1)) ORDER BY o.id DESC LIMIT 51"
                ),
                params![user, before, q.search, q.role],
            )?))
        }
        "order" => {
            let access = if admin {
                "1=1"
            } else {
                "(o.buyer=?1 OR o.seller=?1)"
            };
            let payment_visible = "(o.state='awaiting_payment' AND julianday(o.deadline)>julianday(?3)) OR o.state IN('paid','disputed') OR o.late_state='open'";
            let mut value=json_rows(c,&format!("SELECT json_object({ORDER_FIELDS},'instructions',CASE WHEN {payment_visible} THEN o.instructions END,'qr',CASE WHEN {payment_visible} THEN o.qr END,'reference','VP'||upper(substr(o.id,-14))) FROM market_voucher_orders o WHERE {access} AND o.id=?2"),params![user,q.id,time])?.into_iter().next().ok_or_else(missing)?;
            value["restricted"] = json!(orders::restriction(c, &q.id)?.is_some());
            if admin {
                value["parties"]=json_rows(c,"SELECT json_object('buyer',b.email_normalized,'seller',s.email_normalized) FROM market_voucher_orders o JOIN users b ON b.id=o.buyer JOIN users s ON s.id=o.seller WHERE o.id=?1",params![q.id])?.into_iter().next().ok_or_else(missing)?;
            }
            Ok(value)
        }
        "events" => {
            let allowed:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM market_voucher_orders WHERE id=?1 AND (?2 OR buyer=?3 OR seller=?3))",params![q.id,admin,user],|r|r.get(0)).storage()?;
            if !allowed {
                return Err(missing());
            }
            let before = if q.before.is_empty() {
                i64::MAX
            } else {
                q.before
                    .parse::<i64>()
                    .map_err(|_| invalid("Invalid history cursor"))?
            };
            Ok(page(json_rows(c,"SELECT json_object('id',CAST(e.id AS TEXT),'action',e.action,'note',e.note,'at',e.created_at,
                'role',CASE WHEN e.actor=o.buyer THEN 'buyer' WHEN e.actor=o.seller THEN 'seller' WHEN e.actor IS NULL THEN 'system' ELSE 'handler' END)
                FROM market_voucher_events e JOIN market_voucher_orders o ON o.id=e.object_id WHERE e.object_kind='order' AND o.id=?1 AND e.id<?2 ORDER BY e.id DESC LIMIT 51",params![q.id,before])?))
        }
        "overview" if admin => {
            let (issued,redeemed,open,frozen):(i64,i64,i64,i64)=c.query_row("SELECT COALESCE(SUM(face_minor),0),COALESCE(SUM(CASE WHEN state='redeemed' THEN face_minor END),0),COALESCE(SUM(CASE WHEN state!='redeemed' THEN face_minor END),0),COALESCE(SUM(CASE WHEN frozen THEN face_minor END),0) FROM market_voucher_cards",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).storage()?;
            // Keep prices grouped by currency; they are private offline agreements.
            let mut totals = std::collections::BTreeMap::<String, i128>::new();
            let mut stmt=c.prepare("SELECT currency,price_minor,SUM(quantity) FROM market_voucher_orders WHERE state='delivered' GROUP BY currency,price_minor").storage()?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                })
                .storage()?;
            for row in rows {
                let (currency, price, quantity) = row.storage()?;
                *totals.entry(currency).or_default() += i128::from(price) * i128::from(quantity);
            }
            let sales:Vec<_>=totals.into_iter().map(|(currency,total)|json!({"currency":currency,"agreedMinor":total.to_string()})).collect();
            Ok(
                json!({"issuedMinor":issued,"redeemedMinor":redeemed,"outstandingMinor":open,"frozenMinor":frozen,"sales":sales}),
            )
        }
        // Owner-only views: `admin_read` limits dispute handlers to cases.
        "handlers" if admin => {
            let mut rows = json_rows(
                c,
                "SELECT json_object('userId',h.user_id,'email',u.email_normalized,'version',h.version,'enabled',json(CASE WHEN h.enabled THEN 'true' ELSE 'false' END),'updatedAt',h.updated_at) FROM market_voucher_dispute_handlers h JOIN users u ON u.id=h.user_id WHERE h.user_id<?1 ORDER BY h.user_id DESC LIMIT 51",
                params![before],
            )?;
            for row in &mut rows {
                let email = row["email"].as_str().unwrap_or_default().to_owned();
                row["isAdmin"] = json!(admins.contains(&email));
            }
            Ok(page_by(rows, "userId"))
        }
        "sellers" if admin => Ok(page_by(json_rows(
            c,
            "WITH sellers AS (SELECT seller AS id FROM market_voucher_listings UNION SELECT user_id FROM market_voucher_seller_suspensions)
             SELECT json_object('userId',u.id,'email',u.email_normalized,'version',COALESCE(s.version,0),
                'suspended',json(CASE WHEN s.suspended THEN 'true' ELSE 'false' END),'reason',s.reason,
                'activeListings',(SELECT COUNT(*) FROM market_voucher_listings l WHERE l.seller=u.id AND l.active=1),
                'openOrders',(SELECT COUNT(*) FROM market_voucher_orders o WHERE o.seller=u.id AND o.state IN('awaiting_payment','paid','disputed')),
                'updatedAt',s.updated_at)
             FROM sellers x JOIN users u ON u.id=x.id LEFT JOIN market_voucher_seller_suspensions s ON s.user_id=u.id
             WHERE u.id<?1 AND (?2='' OR instr(u.email_normalized,lower(?2))>0 OR u.id=?2)
             ORDER BY u.id DESC LIMIT 51",
            params![before, q.search],
        )?, "userId")),
        _ => Err(invalid("Unknown voucher view")),
    }
}

// Include outstanding false-payment decisions so that another administrator
// can review and correct a restriction after the underlying order is closed.
const HANDLER_CASE: &str = "o.buyer!=?1 AND o.seller!=?1 AND (o.state='disputed' OR o.late_state='open' OR EXISTS(SELECT 1 FROM market_financial_risk_events e WHERE e.kind='c2c_false_payment' AND e.object_id=o.id AND NOT EXISTS(SELECT 1 FROM market_financial_risk_events r WHERE r.kind='c2c_false_payment_cleared' AND r.object_id=e.id)))";
pub(super) fn handler_can_read(c: &Connection, user: &str, id: &str) -> Result<bool, AppError> {
    c.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM market_voucher_orders o WHERE {HANDLER_CASE} AND o.id=?2)"
        ),
        params![user, id],
        |r| r.get(0),
    )
    .storage()
}
