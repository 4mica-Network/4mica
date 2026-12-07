use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use alloy::primitives::{Address, B256, U256};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ThrottleError {
    #[error("too many requests; retry shortly")]
    RateLimited,
    #[error("address {address} has exceeded its rate limit; retry shortly")]
    AddressRateLimited { address: Address },
    #[error("too many requests in flight; retry shortly")]
    TooManyInFlight,
    #[error("this authorization is already being submitted")]
    DuplicateInFlight,
    #[error("relayer balance {balance} is at or below the configured floor {floor}")]
    RelayerBalanceTooLow { balance: U256, floor: U256 },
}

#[derive(Clone, Debug)]
pub struct SponsorLimits {
    pub max_in_flight: usize,
    pub per_address_limit: usize,
    pub global_limit: usize,
    pub window: Duration,
    pub min_relayer_balance_wei: U256,
    pub max_tracked_addresses: usize,
    pub max_gas: u64,
}

impl Default for SponsorLimits {
    fn default() -> Self {
        Self {
            max_in_flight: 16,
            per_address_limit: 5,
            global_limit: 60,
            window: Duration::from_secs(60),
            min_relayer_balance_wei: U256::ZERO,
            max_tracked_addresses: 10_000,
            max_gas: 600_000,
        }
    }
}

#[derive(Debug, Default)]
pub struct RequestCharge {
    counted: bool,
}

#[derive(Default)]
struct GuardState {
    per_address: HashMap<Address, VecDeque<Instant>>,
    global: VecDeque<Instant>,
    in_flight: HashSet<(Address, B256)>,
    last_sweep: Option<Instant>,
}

pub struct SponsorGuard {
    limits: SponsorLimits,
    state: Mutex<GuardState>,
}

impl SponsorGuard {
    pub fn new(limits: SponsorLimits) -> Arc<Self> {
        Arc::new(Self {
            limits,
            state: Mutex::new(GuardState::default()),
        })
    }

    pub fn limits(&self) -> &SponsorLimits {
        &self.limits
    }

    pub fn check_global(&self) -> Result<(), ThrottleError> {
        let now = Instant::now();
        let mut state = self.lock();

        prune(&mut state.global, now, self.limits.window);
        if state.global.len() >= self.limits.global_limit {
            return Err(ThrottleError::RateLimited);
        }
        state.global.push_back(now);
        Ok(())
    }

    pub fn reserve(
        self: &Arc<Self>,
        from: Address,
        nonce: B256,
    ) -> Result<SponsorPermit, ThrottleError> {
        self.reserve_for(from, nonce, &mut RequestCharge::default())
    }

    pub fn reserve_for(
        self: &Arc<Self>,
        from: Address,
        nonce: B256,
        charge: &mut RequestCharge,
    ) -> Result<SponsorPermit, ThrottleError> {
        let now = Instant::now();
        let mut state = self.lock();

        if state.in_flight.len() >= self.limits.max_in_flight {
            return Err(ThrottleError::TooManyInFlight);
        }
        if state.in_flight.contains(&(from, nonce)) {
            return Err(ThrottleError::DuplicateInFlight);
        }

        if !charge.counted {
            self.count_against_address(&mut state, from, now)?;
            charge.counted = true;
        }
        // Inserted last: every failure above returns first, so there is no slot to roll back.
        state.in_flight.insert((from, nonce));

        Ok(SponsorPermit {
            guard: Arc::clone(self),
            from,
            nonce,
        })
    }

    fn count_against_address(
        &self,
        state: &mut GuardState,
        from: Address,
        now: Instant,
    ) -> Result<(), ThrottleError> {
        if state.per_address.len() >= self.limits.max_tracked_addresses
            && !state.per_address.contains_key(&from)
        {
            let window = self.limits.window;
            let due = state
                .last_sweep
                .is_none_or(|last| now.duration_since(last) >= window / 4);
            if due {
                state.last_sweep = Some(now);
                state.per_address.retain(|_, seen| {
                    prune(seen, now, window);
                    !seen.is_empty()
                });
            }
            if state.per_address.len() >= self.limits.max_tracked_addresses {
                return Err(ThrottleError::RateLimited);
            }
        }

        let seen = state.per_address.entry(from).or_default();
        prune(seen, now, self.limits.window);
        if seen.len() >= self.limits.per_address_limit {
            return Err(ThrottleError::AddressRateLimited { address: from });
        }
        seen.push_back(now);
        Ok(())
    }

    pub fn check_relayer_balance(&self, balance: U256) -> Result<(), ThrottleError> {
        if !self.limits.min_relayer_balance_wei.is_zero()
            && balance <= self.limits.min_relayer_balance_wei
        {
            return Err(ThrottleError::RelayerBalanceTooLow {
                balance,
                floor: self.limits.min_relayer_balance_wei,
            });
        }
        Ok(())
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, GuardState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn release(&self, from: Address, nonce: B256) {
        self.lock().in_flight.remove(&(from, nonce));
    }

    #[cfg(test)]
    fn in_flight_len(&self) -> usize {
        self.lock().in_flight.len()
    }
}

pub struct SponsorPermit {
    guard: Arc<SponsorGuard>,
    from: Address,
    nonce: B256,
}

impl std::fmt::Debug for SponsorPermit {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SponsorPermit")
            .field("from", &self.from)
            .field("nonce", &self.nonce)
            .finish()
    }
}

impl Drop for SponsorPermit {
    fn drop(&mut self) {
        self.guard.release(self.from, self.nonce);
    }
}

fn prune(times: &mut VecDeque<Instant>, now: Instant, window: Duration) {
    while times
        .front()
        .is_some_and(|oldest| now.duration_since(*oldest) >= window)
    {
        times.pop_front();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(byte: u8) -> Address {
        Address::from_slice(&[byte; 20])
    }

    fn limits() -> SponsorLimits {
        SponsorLimits {
            max_in_flight: 32,
            per_address_limit: 32,
            global_limit: 32,
            window: Duration::from_secs(60),
            min_relayer_balance_wei: U256::ZERO,
            max_tracked_addresses: 32,
            max_gas: 600_000,
        }
    }

    #[test]
    fn global_limit_bounds_requests_before_verification() {
        let guard = SponsorGuard::new(SponsorLimits {
            global_limit: 3,
            ..limits()
        });
        for _ in 0..3 {
            guard.check_global().expect("within limit");
        }
        let err = guard.check_global().expect_err("expected rate limit");
        assert!(matches!(err, ThrottleError::RateLimited));
    }

    #[test]
    fn per_address_limit_applies_to_a_verified_signer() {
        let guard = SponsorGuard::new(SponsorLimits {
            per_address_limit: 2,
            ..limits()
        });
        let _first = guard.reserve(addr(1), B256::repeat_byte(1)).expect("first");
        let _second = guard
            .reserve(addr(1), B256::repeat_byte(2))
            .expect("second");
        let err = guard
            .reserve(addr(1), B256::repeat_byte(3))
            .expect_err("expected per-address limit");
        assert!(matches!(err, ThrottleError::AddressRateLimited { .. }));
    }

    #[test]
    fn in_flight_slots_are_released_on_drop() {
        let guard = SponsorGuard::new(limits());
        {
            let _permit = guard
                .reserve(addr(1), B256::repeat_byte(1))
                .expect("permit");
            assert_eq!(guard.in_flight_len(), 1);
        }
        assert_eq!(guard.in_flight_len(), 0);
    }

    #[test]
    fn max_in_flight_bounds_concurrent_submissions() {
        let guard = SponsorGuard::new(SponsorLimits {
            max_in_flight: 2,
            ..limits()
        });
        let _a = guard.reserve(addr(1), B256::repeat_byte(1)).expect("a");
        let _b = guard.reserve(addr(2), B256::repeat_byte(2)).expect("b");
        let err = guard
            .reserve(addr(3), B256::repeat_byte(3))
            .expect_err("expected in-flight cap");
        assert!(matches!(err, ThrottleError::TooManyInFlight));
    }

    #[test]
    fn the_same_authorization_cannot_be_submitted_twice_concurrently() {
        let guard = SponsorGuard::new(limits());
        let _first = guard.reserve(addr(1), B256::repeat_byte(9)).expect("first");
        let err = guard
            .reserve(addr(1), B256::repeat_byte(9))
            .expect_err("expected duplicate rejection");
        assert!(matches!(err, ThrottleError::DuplicateInFlight));
    }

    #[test]
    fn a_request_counts_once_against_its_address_however_often_it_reserves() {
        let guard = SponsorGuard::new(SponsorLimits {
            per_address_limit: 1,
            ..limits()
        });
        let mut request = RequestCharge::default();
        for cycle in 0..20 {
            guard
                .reserve_for(addr(1), B256::repeat_byte(cycle), &mut request)
                .expect("the request was already counted");
        }

        let err = guard
            .reserve(addr(1), B256::repeat_byte(0xff))
            .expect_err("a second request is over the limit");
        assert!(matches!(err, ThrottleError::AddressRateLimited { .. }));
    }

    #[test]
    fn a_request_refused_by_the_address_limit_stays_refused() {
        let guard = SponsorGuard::new(SponsorLimits {
            per_address_limit: 1,
            ..limits()
        });
        let _earlier = guard.reserve(addr(1), B256::repeat_byte(1)).expect("first");

        let mut request = RequestCharge::default();
        for cycle in 2..4 {
            let err = guard
                .reserve_for(addr(1), B256::repeat_byte(cycle), &mut request)
                .expect_err("the address is over its limit");
            assert!(matches!(err, ThrottleError::AddressRateLimited { .. }));
        }
    }

    #[test]
    fn a_counted_request_is_still_bound_by_the_in_flight_checks() {
        let guard = SponsorGuard::new(SponsorLimits {
            max_in_flight: 2,
            ..limits()
        });
        let mut request = RequestCharge::default();
        let _a = guard
            .reserve_for(addr(1), B256::repeat_byte(1), &mut request)
            .expect("a");
        let duplicate = guard
            .reserve_for(addr(1), B256::repeat_byte(1), &mut request)
            .expect_err("same authorization");
        assert!(matches!(duplicate, ThrottleError::DuplicateInFlight));
        let _b = guard
            .reserve_for(addr(1), B256::repeat_byte(2), &mut request)
            .expect("b");
        let full = guard
            .reserve_for(addr(1), B256::repeat_byte(3), &mut request)
            .expect_err("in-flight cap");
        assert!(matches!(full, ThrottleError::TooManyInFlight));
    }

    #[test]
    fn a_denied_reservation_leaves_no_in_flight_slot_behind() {
        let guard = SponsorGuard::new(SponsorLimits {
            per_address_limit: 2,
            ..limits()
        });
        let _a = guard.reserve(addr(1), B256::repeat_byte(1)).expect("a");
        let _b = guard.reserve(addr(1), B256::repeat_byte(2)).expect("b");
        assert_eq!(guard.in_flight_len(), 2);

        guard
            .reserve(addr(1), B256::repeat_byte(3))
            .expect_err("per-address limit");
        assert_eq!(
            guard.in_flight_len(),
            2,
            "a denied reservation must release the slot it speculatively took"
        );
    }

    #[test]
    fn tracked_addresses_are_capped() {
        let guard = SponsorGuard::new(SponsorLimits {
            max_tracked_addresses: 2,
            ..limits()
        });
        let _a = guard.reserve(addr(1), B256::repeat_byte(1)).expect("a");
        let _b = guard.reserve(addr(2), B256::repeat_byte(2)).expect("b");
        let err = guard
            .reserve(addr(3), B256::repeat_byte(3))
            .expect_err("expected rejection");
        assert!(matches!(err, ThrottleError::RateLimited));
    }

    #[test]
    fn relayer_balance_floor_is_enforced_when_set() {
        let guard = SponsorGuard::new(SponsorLimits {
            min_relayer_balance_wei: U256::from(1_000u64),
            ..limits()
        });

        guard
            .check_relayer_balance(U256::from(1_001u64))
            .expect("above floor");
        let err = guard
            .check_relayer_balance(U256::from(1_000u64))
            .expect_err("at floor is not above it");
        assert!(matches!(err, ThrottleError::RelayerBalanceTooLow { .. }));
    }

    #[test]
    fn relayer_balance_floor_is_disabled_by_default() {
        let guard = SponsorGuard::new(limits());
        guard
            .check_relayer_balance(U256::ZERO)
            .expect("zero floor disables the check");
    }
}
