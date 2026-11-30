//! Authenticated Server summaries. A cache hit always belongs to the current grant and watermark.
use super::*;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ModelCharge {
    model: String,
    attempts: u64,
    unconfirmed_attempts: u64,
    confirmed_picos: String,
    legacy_estimate_picos: String,
    conservative_picos: String,
    partial_picos: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Scope {
    router_url: String,
    installation_id: String,
    share_id: String,
    email: String,
    entitlement_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ServerBreakdown {
    scope: Scope,
    status: ValueQuotaStatus,
    rows: Vec<ModelCharge>,
}

#[derive(Serialize)]
pub(crate) struct ChargeBreakdown {
    pub(crate) stale: bool,
    pub(crate) status: ValueQuotaView,
    rows: Vec<ModelCharge>,
}

fn verify_sum(rows: &[ModelCharge], observed: &str) -> Result<(), AppError> {
    let invalid = || AppError::Conflict("quota breakdown does not reconcile".into());
    let mut models = BTreeSet::new();
    let mut sum = 0i128;
    for row in rows {
        if row.attempts == 0
            || row.unconfirmed_attempts > row.attempts
            || !models.insert(&row.model)
        {
            return Err(invalid());
        }
        for amount in [
            &row.confirmed_picos,
            &row.legacy_estimate_picos,
            &row.conservative_picos,
            &row.partial_picos,
        ] {
            sum = sum
                .checked_add(unsigned_decimal(amount).map_err(|_| invalid())?)
                .ok_or_else(invalid)?;
        }
    }
    if sum != unsigned_decimal(observed).map_err(|_| invalid())? {
        return Err(invalid());
    }
    Ok(())
}

fn entitlement(grant: &ShareUserGrant) -> Result<Option<&str>, AppError> {
    if grant.manager == crate::models::ShareGrantManager::RouterShareMarket {
        return grant
            .entitlement_id
            .as_deref()
            .filter(|id| !id.is_empty())
            .map(Some)
            .ok_or_else(|| AppError::Conflict("quota entitlement unavailable".into()));
    }
    Ok(None)
}

fn active_grant(
    conn: &Connection,
    share: &str,
    email: &str,
) -> Result<(String, ShareUserGrant), AppError> {
    let row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT installation_id,user_grants_json FROM shares WHERE share_id=?1",
            params![share],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(db_error)?;
    let (installation, raw) = row.ok_or_else(|| AppError::NotFound("Share not found".into()))?;
    let grant = parse_share_user_grants(raw)
        .map_err(db_error)?
        .remove(email)
        .filter(|g| g.active && g.policy.value_quota.is_some())
        .ok_or_else(|| AppError::NotFound("no active value quota for this user".into()))?;
    Ok((installation, grant))
}

impl AppStore {
    pub(crate) async fn cached_quota_breakdown(
        &self,
        share: &str,
        email: &str,
    ) -> Result<Option<ChargeBreakdown>, AppError> {
        let conn = self.conn.lock().await;
        let (installation, grant) = active_grant(&conn, share, email)?;
        let now = Utc::now();
        let w = expected_window(&grant, now)?;
        let cached:Option<(String,String,i64,i64,String)>=conn.query_row(
            "SELECT p.payload_json,b.rows_json,p.usage_watermark,b.usage_watermark,b.status_json FROM share_value_quota_projections p
             JOIN share_value_quota_breakdowns b USING(installation_id,share_id,email,window_id,policy_epoch)
             WHERE p.installation_id=?1 AND p.share_id=?2 AND p.email=?3 AND p.window_id=?4 AND b.entitlement_id IS ?5",
            params![installation,share,email,w.id,entitlement(&grant)?],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(db_error)?;
        let Some((projection, rows, latest, mark, saved)) = cached else {
            return Ok(None);
        };
        let stale = latest != mark;
        let status =
            serde_json::from_str(if stale { &saved } else { &projection }).map_err(db_error)?;
        if current_projection(&grant, &status, now).is_err() {
            return Ok(None);
        }
        let rows: Vec<ModelCharge> = serde_json::from_str(&rows).map_err(db_error)?;
        verify_sum(&rows, &status.observed_picos)?;
        Ok(Some(ChargeBreakdown {
            stale: stale
                || now.timestamp_millis().saturating_sub(status.synced_at_ms) > PROJECTION_FRESH_MS,
            status: ValueQuotaView::new(&grant, status),
            rows,
        }))
    }

    pub(crate) async fn accept_quota_breakdown(
        &self,
        share: &str,
        email: &str,
        installation: &str,
        mut data: ServerBreakdown,
    ) -> Result<ChargeBreakdown, AppError> {
        let conn = self.conn.lock().await;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let (active, grant) = active_grant(&tx, share, email)?;
        if active != installation
            || data.scope.installation_id != installation
            || data.scope.share_id != share
            || data.scope.email != email
            || data.status.email != email
            || data.scope.router_url.is_empty()
            || data.scope.entitlement_id.as_deref() != entitlement(&grant)?
        {
            return Err(AppError::Conflict("quota scope changed".into()));
        }
        let now = Utc::now();
        current_projection(&grant, &data.status, now)?;
        verify_sum(&data.rows, &data.status.observed_picos)?;
        let report = validate_watermark(WatermarkPayload {
            share_id: share.into(),
            status: data.status,
        })?;
        data.status = report.status.clone();
        let ack = apply_watermark(&tx, installation, report)?;
        if ack["usageWatermark"].as_u64() != Some(data.status.usage_watermark) {
            return Err(AppError::Conflict(
                "a newer quota snapshot is available".into(),
            ));
        }
        data.status.synced_at_ms = now.timestamp_millis();
        let json = serde_json::to_string(&data.status).map_err(db_error)?;
        let rows = serde_json::to_string(&data.rows).map_err(db_error)?;
        tx.execute("INSERT INTO share_value_quota_breakdowns(installation_id,share_id,email,window_id,policy_epoch,entitlement_id,usage_watermark,rows_json,status_json)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
            ON CONFLICT(installation_id,share_id,email,window_id) DO UPDATE SET policy_epoch=excluded.policy_epoch,entitlement_id=excluded.entitlement_id,
            usage_watermark=excluded.usage_watermark,rows_json=excluded.rows_json,status_json=excluded.status_json",
            params![installation,share,email,data.status.window_id,data.status.policy_epoch,entitlement(&grant)?,i64::try_from(data.status.usage_watermark).map_err(db_error)?,rows,json]).map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(ChargeBreakdown {
            stale: false,
            status: ValueQuotaView::new(&grant, data.status),
            rows: data.rows,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reconciliation_counts_historical_charges_at_pico_precision() {
        let charge = |model: &str, confirmed: &str, legacy: &str| ModelCharge {
            model: model.into(),
            attempts: 1,
            unconfirmed_attempts: 0,
            confirmed_picos: confirmed.into(),
            legacy_estimate_picos: legacy.into(),
            conservative_picos: "0".into(),
            partial_picos: "0".into(),
        };
        let mut rows = vec![
            charge("a", "165108030400000", "713290088000000"),
            charge("b", "14202889400000", "28897942000000"),
            charge("c", "1862640000", "0"),
            charge("d", "7400000", "0"),
        ];
        let expected = "921500819840000";
        assert!(verify_sum(&rows, expected).is_ok());
        assert!(verify_sum(&rows, "921500819840001").is_err());
        rows.push(charge("a", "0", "0"));
        assert!(verify_sum(&rows, expected).is_err());
    }
}
