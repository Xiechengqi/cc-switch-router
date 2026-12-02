//! Top-up limits apply to the amount the buyer pays. The cent-rounded
//! maintenance fee is deducted from it, so paying $10 at 5% credits $9.50.
//! The product range is fixed (US$1–US$1,000); a channel can only narrow what
//! a buyer sees when a legacy configuration is stricter. The JSON keeps the
//! `min/maxCreditMinor` names for the entered-amount range.
use super::{AppError, MAX_TOPUP_MINOR, MIN_TOPUP_MINOR, StatusCode};
use crate::market_wallet_policy::topup_amounts;
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TopupAmountLimits {
    pub min_topup_minor: i64,
    pub max_topup_minor: i64,
    pub min_credit_minor: Option<i64>,
    pub max_credit_minor: Option<i64>,
    pub maintenance_fee_bps: i64,
    pub policy_version: i64,
}

impl TopupAmountLimits {
    pub fn new(min: i64, max: i64, fee_bps: i64, policy_version: i64) -> Result<Self, AppError> {
        // Validate even an empty range so corrupt fee policies fail closed.
        if !(0..=10_000).contains(&fee_bps) {
            return Err(AppError::BadRequest("invalid maintenance rate".into()));
        }
        let lower = min.max(MIN_TOPUP_MINOR);
        let upper = max.min(MAX_TOPUP_MINOR);
        let feasible = lower <= upper;
        Ok(Self {
            min_topup_minor: min,
            max_topup_minor: max,
            min_credit_minor: feasible.then_some(lower),
            max_credit_minor: feasible.then_some(upper),
            maintenance_fee_bps: fee_bps,
            policy_version,
        })
    }

    /// Checks the amount paid and returns `(fee, credit)`.
    pub fn validate_amount(&self, pay: i64) -> Result<(i64, i64), AppError> {
        let amounts = (MIN_TOPUP_MINOR..=MAX_TOPUP_MINOR)
            .contains(&pay)
            .then(|| topup_amounts(pay, self.maintenance_fee_bps).ok())
            .flatten();
        if let (Some(min), Some(max), Some(amounts)) =
            (self.min_credit_minor, self.max_credit_minor, amounts)
            && (min..=max).contains(&pay)
        {
            return Ok(amounts);
        }
        Err(AppError::Coded {
            status: StatusCode::BAD_REQUEST,
            code: "MARKET_TOPUP_AMOUNT_OUT_OF_RANGE",
            message: "top-up amount is outside the range; the maintenance fee is deducted from it"
                .into(),
            details: serde_json::json!({
                "minTopupMinor": self.min_topup_minor, "maxTopupMinor": self.max_topup_minor,
                "minCreditMinor": self.min_credit_minor, "maxCreditMinor": self.max_credit_minor,
                "maintenanceFeeBps": self.maintenance_fee_bps, "policyVersion": self.policy_version,
                "payMinor": pay,
            }),
        })
    }
}

/// The coded range error for an amount outside the fixed product range,
/// raised before any channel is consulted.
pub(super) fn out_of_fixed_range(pay: i64) -> AppError {
    AppError::Coded {
        status: StatusCode::BAD_REQUEST,
        code: "MARKET_TOPUP_AMOUNT_OUT_OF_RANGE",
        message: "top-up amount is outside the range; the maintenance fee is deducted from it"
            .into(),
        details: serde_json::json!({
            "minTopupMinor": MIN_TOPUP_MINOR, "maxTopupMinor": MAX_TOPUP_MINOR,
            "minCreditMinor": MIN_TOPUP_MINOR, "maxCreditMinor": MAX_TOPUP_MINOR,
            "creditMinor": pay,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn topup_limits_bound_the_payment_and_deduct_the_fee() {
        for fee_bps in [0, 500, 9_999] {
            let limits = TopupAmountLimits::new(100, 100_000, fee_bps, 7).unwrap();
            assert_eq!(limits.min_credit_minor, Some(100));
            assert_eq!(limits.max_credit_minor, Some(100_000));
            for pay in [100, 95_238, 100_000] {
                assert_eq!(
                    limits.validate_amount(pay).unwrap(),
                    topup_amounts(pay, fee_bps).unwrap()
                );
            }
            assert!(limits.validate_amount(99).is_err());
            assert!(limits.validate_amount(100_001).is_err());
        }
        let limits = TopupAmountLimits::new(100, 100_000, 500, 7).unwrap();
        assert_eq!(limits.validate_amount(1_000).unwrap(), (50, 950));
        assert_eq!(limits.validate_amount(100_000).unwrap(), (5_000, 95_000));
    }

    #[test]
    fn a_full_fee_credits_nothing_and_is_refused() {
        let limits = TopupAmountLimits::new(100, 100_000, 10_000, 1).unwrap();
        assert!(limits.validate_amount(1_000).is_err());
    }

    #[test]
    fn fixed_range_error_is_the_coded_buyer_range() {
        let AppError::Coded { code, details, .. } = out_of_fixed_range(50) else {
            panic!("expected coded range error")
        };
        assert_eq!(code, "MARKET_TOPUP_AMOUNT_OUT_OF_RANGE");
        assert_eq!(details["minCreditMinor"], 100);
        assert_eq!(details["maxCreditMinor"], 100_000);
        assert_eq!(details["creditMinor"], 50);
    }

    #[test]
    fn topup_limits_preserve_empty_ranges_and_reject_invalid_policy() {
        for (min, max, fee) in [(1, 99, 500), (100_001, 200_000, 10_000), (500, 100, 0)] {
            let limits = TopupAmountLimits::new(min, max, fee, 1).unwrap();
            assert_eq!(
                (limits.min_credit_minor, limits.max_credit_minor),
                (None, None)
            );
            assert!(limits.validate_amount(100).is_err());
        }
        assert!(TopupAmountLimits::new(100, 100_000, -1, 1).is_err());
        assert!(TopupAmountLimits::new(100, 100_000, 10_001, 1).is_err());
    }
}
