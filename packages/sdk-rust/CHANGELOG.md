# Changelog

## 2.1.0 - 2026-12-04

### Migrating from 2.0

- `WithdrawError` and `SettlementError` have new variants, so a `match` that
  lists every variant needs a new arm or a `_` arm.
- `PaymentClient::list_received` is deprecated. Core no longer records new
  payments on the route it reads, so it returns only old ones. Core's
  per-cycle `GET /core/recipients/{recipient}/guarantees` replaces it; this
  crate does not wrap that route yet.

### Changed

- Contract reverts decode to typed variants. `WithdrawError` gains
  `InvalidSignature`, `AuthorizationExpired`, `AuthorizationNotYetValid` and
  `AuthorizationAlreadyUsed`. `SettlementError` gains a variant for each
  ClearingHouse error a payment or claim can hit (`CycleUnderfunded`,
  `AlreadyPaid`, `PaymentWindowElapsed`, …), and for the Treasury errors the
  ClearingHouse passes up while it moves escrow: `Paused`, `TransferFailed`,
  `EscrowUnderflow`, `ReconciliationLoss` and `EthReconciliationLoss`.
- A contract error with no variant is reported by its name and selector,
  not only its selector.
- The contract bindings declare every error the Treasury and ClearingHouse
  can raise, and `withdrawalRequests(user, asset)`, which returns the grace
  period each request was made under.
