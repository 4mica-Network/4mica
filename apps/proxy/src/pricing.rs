use std::cmp::Ordering;

use entities::account;

/// What one of an account's credits costs, in micro-USD: `micros / credits`, kept as a fraction so
/// a $16 plan of 3000 credits loses nothing to rounding.
#[derive(Clone, Copy, Debug)]
pub struct CreditPrice {
    micros: u128,
    credits: u128,
    /// The provider's default micro-USD per credit, which sizes calls on a free plan.
    default: u128,
}

impl CreditPrice {
    /// The plan's monthly price over its monthly quota; the provider's default when a paid plan has
    /// no quota to divide by.
    pub fn of(account: &account::Model, default_micros: u64) -> Self {
        let micros = account.price_cents.max(0) as u128 * 10_000;
        let default = default_micros.max(1) as u128;
        let (micros, credits) = match account.limits.monthly_quota {
            Some(quota) if quota > 0 => (micros, quota as u128),
            _ if micros == 0 => (0, 1),
            _ => (default, 1),
        };
        Self {
            micros,
            credits,
            default,
        }
    }

    /// What `credits` cost, in micro-USD, rounded up.
    pub fn cost(&self, credits: u64) -> u64 {
        (credits as u128 * self.micros).div_ceil(self.credits) as u64
    }

    /// The most credits `budget` micro-USD can pay for; a free plan counts them at the default price.
    pub fn credits_within(&self, budget: u64) -> u64 {
        let (price, credits) = self.sizing();
        (budget as u128 * credits / price) as u64
    }

    /// Returns `(micros, credits)`. Uses the default price for a free plan, to avoid dividing by zero.
    fn sizing(&self) -> (u128, u128) {
        match self.micros {
            0 => (self.default, 1),
            micros => (micros, self.credits),
        }
    }

    /// Converts micro-USD to credits, rounded up.
    pub fn credits_for(&self, micros: u64) -> u64 {
        let (price, credits) = self.sizing();
        u64::try_from((micros as u128 * credits).div_ceil(price)).unwrap_or(u64::MAX)
    }

    /// Orders cheaper credits first.
    pub fn compare(&self, other: &Self) -> Ordering {
        (self.micros * other.credits).cmp(&(other.micros * self.credits))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use entities::account::Limits;

    fn plan(price_cents: i64, monthly_quota: Option<u64>) -> CreditPrice {
        let account = account::Model {
            id: 1,
            provider: "p".into(),
            name: "a".into(),
            limits: Limits {
                monthly_quota,
                ..Limits::default()
            },
            price_cents,
            enabled: true,
            created_at: Utc::now().into(),
        };
        CreditPrice::of(&account, 2_000)
    }

    #[test]
    fn a_free_plan_costs_nothing_but_sizes_calls_at_the_default() {
        let free = plan(0, Some(500));
        assert_eq!(free.cost(7), 0);
        assert_eq!(free.credits_within(10_000), 5);
    }

    #[test]
    fn a_paid_plan_prices_credits_from_its_price_and_quota() {
        let hobby = plan(1_600, Some(3_000));
        assert_eq!(hobby.cost(1), 5_334);
        assert_eq!(hobby.cost(3), 16_000);
        assert_eq!(hobby.credits_within(10_000), 1);
        assert_eq!(hobby.credits_within(16_000), 3);
    }

    #[test]
    fn a_paid_plan_without_a_quota_uses_the_default() {
        let metered = plan(1_600, None);
        assert_eq!(metered.cost(3), 6_000);
        assert_eq!(metered.credits_within(10_000), 5);
    }

    #[test]
    fn a_pay_per_use_account_counts_in_micro_dollars() {
        let metered = plan(5_000, Some(50_000_000));
        assert_eq!(metered.credits_within(300_000), 300_000);
        assert_eq!(metered.credits_for(150_000), 150_000);
        assert_eq!(metered.cost(150_000), 150_000);
    }

    #[test]
    fn a_reported_cost_rounds_up_to_whole_credits() {
        let hobby = plan(1_600, Some(3_000));
        assert_eq!(hobby.credits_for(5_333), 1);
        assert_eq!(hobby.credits_for(5_334), 2);
        assert_eq!(hobby.credits_for(0), 0);
    }

    #[test]
    fn cheaper_credits_order_first() {
        let free = plan(0, Some(500));
        let hobby = plan(1_600, Some(3_000));
        let standard = plan(8_300, Some(100_000));
        assert_eq!(free.compare(&standard), Ordering::Less);
        assert_eq!(standard.compare(&hobby), Ordering::Less);
        assert_eq!(hobby.compare(&hobby), Ordering::Equal);
    }
}
