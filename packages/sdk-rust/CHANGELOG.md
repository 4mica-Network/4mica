# Changelog

## 2.5.0 - Unreleased

### Migrating from 2.4

- `SponsorshipError::Rejected` and `DepositError::Facilitator` have a new
  field, `transaction`. Code that builds either one, or matches its fields
  without `..`, needs the field added.

### Added

- `transaction` on `SponsorshipError::Rejected` and
  `DepositError::Facilitator`: the hash the facilitator returns when it
  refuses after broadcasting, as with `settlement_pending`. Check it on-chain
  before sending again.

### Fixed

- A sponsored withdrawal, claim or payment that the facilitator already
  submitted is no longer sent again as the caller's own transaction. On
  withdrawals, `settlement_pending`, `invalid_transaction_state` and
  `duplicate_in_flight` used to start the self-funded fallback, and on claims
  and payments `duplicate_in_flight` did. Each now surfaces as
  `SponsorshipError::Rejected`.

## 2.4.0 - 2026-12-14

### Changed

- Ethereum mainnet (`eip155:1`) is live. `Network::Ethereum.facilitator_url()`
  is now `https://payment.4mica.io/`, as for `Network::Base`, so ERC-20
  deposits, withdrawals and cycle payments on Ethereum go gasless by default.
  Before, it was `None` and every action there was self-funded.

## 2.3.0 - 2026-12-10

### Migrating from 2.2

- `WithdrawReceipt` has a new public field, `recipient`, and `WithdrawError`
  two new variants, `AlreadyRequested` and `InvalidRecipient`. Code that
  builds a `WithdrawReceipt` literal or matches `WithdrawError` exhaustively
  needs the field or the arms added.
- The contract bindings follow core `ed150a6`. `Core4Mica` loses what the
  Treasury no longer has: `collateral(address)`, both `getUser` overloads,
  the three-argument constructor (now `initialize`), the two-argument
  `addStablecoinAsset`, and the errors `DirectTransferNotAllowed`,
  `UserShareUnderflow` and `ZeroAddress`. `collateral(user, asset)` is the
  only overload left, so its generated call is `collateral`, not
  `collateral_1`. `ClearingHouse` loses `ClaimExceedsFundedLiquidity`;
  `SettlementError::ClaimExceedsFundedLiquidity` is still returned for
  deployments that raise it.

### Added

- `client.withdraw.request_to(asset, amount, recipient)` opens a withdrawal
  request that pays `recipient` instead of the signer, through the Treasury's
  `requestWithdrawalTo`. It has the routes and terminals of `request`:
  gasless (the facilitator's `/withdraw` with `action: "requestTo"`),
  self-funded, `sign()`, `authorization(…)` and `verify()`. A zero recipient
  is refused before anything is signed.
- `WithdrawalRequestToAuthorization`, re-exported at the crate root, and
  `digest::eip712_digest_for_request_withdrawal_to`.
- `client.account.withdrawal_recipient(asset)`: where the pending request
  pays out.
- `WithdrawError::AlreadyRequested`: current Treasury deployments refuse a
  second request for an asset while one is pending, where older ones
  overwrite it. `WithdrawError::InvalidRecipient`: the Treasury refused the
  recipient, such as itself.
- Bindings for `withdrawalUnlockTime`, `withdrawalRecipient`,
  `withdrawalIncludesYield`, the `WithdrawalRecipientSet` and
  `WithdrawalYieldIncluded` events, and the errors the upgradeable Treasury
  and ClearingHouse added.

## 2.2.0 - 2026-12-09

### Migrating from 2.1

- `PaymentClient::list_received` reads core's per-cycle
  `GET /core/recipients/{recipient}/guarantees` and takes the cycle to list,
  as the TypeScript and Python SDKs' `listReceived` / `list_received` do.
  **Its signature changes on purpose**: a call with no arguments no longer
  compiles, rather than quietly returning only old rows. Replace
  `client.payment.list_received()` with
  `client.payment.list_received(cycle_id, limit, after)` and read
  `page.guarantees`, following `page.next_cursor`. `cycle_id` is the on-chain
  `B256` id: a position's `cycle_id`, or
  `client.payment.active_cycle(asset).await?.cycle_id`, parsed.
  `RecipientPaymentInfo`, which only the old call returned, is removed.

### Added

- `SettlementClient::positions()` lists what the signer still owes and is
  still owed: one entry per asset and settlement cycle, with the amount, both
  deadlines and whether the commit is confirmed, soonest payment deadline
  first. Pass a position's `cycle_id_text` to `pay` or `claim`.
- `PaymentClient::list_issued(cycle_id, limit, after)`: one page of the
  guarantees the signer issued in a cycle, with each one's status.
- The wire types these return are re-exported at the crate root:
  `ClearingPositionInfo`, `ClearingParticipantRole`, `PayerGuaranteesResponse`,
  `PayerGuaranteeInfo`, `RecipientGuaranteesResponse`,
  `RecipientGuaranteeInfo` and `GuaranteeStatus`.
- `ClientBuilder::from_env()` reads `FOURMICA_*`, which a shell can `export`,
  and falls back to the older `4MICA_*` name of each variable, as the
  TypeScript and Python SDKs do. The two set to different values is a
  `ConfigError`; an empty value counts as unset. Code that sets only
  `4MICA_*` keeps working.

### Changed

- Built on `rpc-4mica` and `crypto-4mica` 2.1.0. 2.1.0 of this crate pinned
  `=2.0.0-alpha.4`, whose crates.io copy predates core's positions and
  guarantee-page types.
- `x-4mica-sdk` and `User-Agent` carry this crate's version
  (`rust-sdk-4mica/2.2.0`). They used to carry the `rpc` crate's
  (`rust-sdk-4mica/2.0.0-alpha.4`), whatever version of this crate sent them.

These calls need a core that serves the positions and guarantee-page routes;
an older one answers 404.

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
