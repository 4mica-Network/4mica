# Changelog

## 2.3.0 - 2026-12-14

### Changed

- Ethereum mainnet (`eip155:1`) is live. The `ethereum` network now brings its
  hosted facilitator, `https://payment.4mica.io/`, as `base` does, so ERC-20
  deposits, withdrawals and cycle payments on Ethereum go gasless by default.
  Before, `NETWORKS["ethereum"].facilitator_url` was `None` and every action
  there was self-funded.

## 2.2.0 - 2026-12-10

Contract ABIs are vendored from `4mica-core` `ed150a6` (2026-12-09).

### Added

- **Withdrawals to another address.** `client.withdraw.request_to(asset,
  amount, recipient)` opens a request whose payout goes to `recipient`
  (`requestWithdrawalTo` on the Treasury). It has the routes `request` has:
  `send()` goes gasless where it can, `gasless()` signs a
  `WithdrawalRequestToAuthorization` (`sign()`, `authorization(auth)`,
  `verify()`) and posts it to the facilitator as `{"action": "requestTo"}`,
  and `self_funded()` sends the wallet's own transaction. The zero address
  is refused: `request()` already pays the account itself. On the facade,
  `await client.withdraw("2 USDC", to="0x...")`.
- `WithdrawReceipt.recipient` and `WithdrawResult.recipient` name the payout
  address of a request made this way. `WithdrawalRequest.recipient` and
  `PendingWithdrawal.recipient` say where a pending request pays: the
  account's own address unless the request named another. They are read
  from the Treasury's `withdrawalRecipient`; a Treasury that predates it
  always pays the account, and is reported that way.
- `digest_for_request_withdrawal_to`, `REQUEST_WITHDRAWAL_TO_TYPE` and
  `ContractGateway.request_withdrawal_to` / `withdrawal_recipient` for code
  that signs or sends on its own.
- `WithdrawalAlreadyRequestedError`: the Treasury now keeps one pending
  request per asset and refuses a second until the first is finalized or
  cancelled. A Treasury deployed before that rule still replaces the pending
  request and restarts its grace period.

### Changed

- `ClaimExceedsFundedLiquidity` and `UserShareUnderflow` are gone from the
  contracts and from the vendored ABIs. Deployments that predate the change
  still raise them, so both still decode to their typed errors.

## 2.1.0 - 2026-12-04

### Migrating from 2.0

- `client.payment.list_received()` takes the cycle to list and returns a page:
  `list_received(cycle_id, limit=None, after=None)` →
  `RecipientGuaranteesPage`. `cycle_id` is the on-chain `bytes32` id
  (`position.cycle_id`, or `(await client.payment.active_cycle(asset)).cycle_id`);
  pass `page.next_cursor` back as `after`.
- `RpcProxy.with_admin_api_key` and `ADMIN_API_KEY_HEADER` are gone: pass a
  bearer token whose role is `admin` with `with_bearer_token` or
  `with_token_provider`.
- `UnsupportedAssetError` takes the arguments every `ContractError` takes.
- With no network named, the SDK connects to Base mainnet. Name
  `base-sepolia` or `ethereum-sepolia` to stay on a testnet.
- `FacilitatorRejectedError` and `RpcProxy.update_user_suspension` take
  their flags by keyword.
- `SupportedTokenInfo.decimals` is an `int`, never `None`.

### Added

- An `ethereum` preset: Ethereum mainnet (`eip155:1`), core at
  `https://ethereum.api.4mica.io/`. It has no hosted facilitator yet, so
  everything on it is self-funded.
- The package ships `py.typed`, so type checkers read its annotations; it
  passes `mypy --strict`.
- **`FourMica`**: a short way in, matching `FourMica` in the TypeScript SDK.
  Connect once, then deposit, pay and withdraw with amounts written the way
  people write them.

  ```python
  async with await FourMica.connect(private_key="0x...") as client:
      await client.deposit("5 USDC")
      response = await client.fetch("https://api.example.com/data")
  ```

  - `FourMica.connect(private_key= | signer= | env=, network=, rpc_url=,
    facilitator_url=, spend=, protocols=, http_client=)`. Each network the
    session touches gets its own `Client`, connected on first use;
    `aclose()` (or `async with`) closes them all, and `await
    client.low_level(network)` hands over the `Client`.
  - `deposit("5 USDC")` resolves the asset against core's token list, checks
    the wallet before anything is signed, goes gasless where it can, and
    returns once core counts the deposit. Running out of time returns
    `status="pending"` instead of raising. "Counted" is read off the
    account's collateral total, so deposits of one asset through a session
    run one after another: started together, two would both be confirmed by
    core counting either.
  - `balance()`, `withdraw()`, `withdrawals()`, `finalize_withdrawal()` and
    `cancel_withdrawal()`. The last two take a token address for an asset
    core no longer lists, so every request `withdrawals()` reports can be
    finalized or cancelled.
  - `fetch(url, method=, **kwargs)` sends an `httpx` request, pays a
    `4mica-credit` x402 challenge within the session's `SpendLimits`
    (default: at most 1 USDC per payment) and retries once.
    `payment_for(response)` reports what was paid. A payment over a limit
    raises `SpendLimitError` before anything is signed.
  - `SpendLimits.total` is one budget per entry for the whole session,
    shared by every network it pays on, and once set refuses an asset no
    entry names; an empty list permits nothing. A payment sent to a seller
    stays counted whatever comes back, a second 402 included.
  - When the seller refuses a payment because core wants a checkpoint
    (`invalid_4mica_credit_checkpoint_required`), `fetch` signs the
    checkpoint for the cycle core names and pays once more, so a session
    paying per request keeps going past core's bound on uncheckpointed
    guarantees instead of being refused until the cycle ends. The second
    payment carries the first one's request id, and core issues one
    guarantee per request id, so the seller can redeem one of them and
    `total` counts it once.
  - After a redirect, `fetch` pays the request that was answered 402, not
    the one it started with, and only on the origin it was asked for. The
    paid retry follows no redirect, so the payment is never forwarded.
  - `positions()` lists what the wallet still owes and is owed, one entry
    per asset and settlement cycle, soonest deadline first. `settle(only=)`
    pays every open debit and claims every open credit, gaslessly where it
    can; with no facilitator a token debit is approved for the exact amount
    and paid by the wallet. One that fails does not stop the others: each
    `SettleResult` says `settled`, `skipped`, `failed` or `unknown`.
- `client.settlement.positions()` and `client.payment.list_issued(cycle_id,
  limit=, after=)`, over core's `/core/participants/{addr}/positions` and
  `/core/payers/{addr}/guarantees`, with `ClearingPosition`,
  `PayerGuaranteeInfo` and `PayerGuaranteesPage`. A position missing a
  field, or with an unknown role or a deadline that is not a time, raises
  `InvalidParamsError` rather than being filled in.
- `fourmica_sdk.app`, for sellers: `AppClient(api_key)` with `resource()`,
  `resolve_customer()` and `report_payment()`; `parse_settlement(context)`
  reads an x402 after-settle hook into what `report_payment` takes, and
  `payment_from_header()` reads an `X-PAYMENT` header. `AppListing` and
  `AppAgent` carry `assetDecimals` for pricing a route in base units.
- `X402Flow.sign_payment()` and `sign_payment_v2()` take `req_id=`: signing
  again for a refused payment under its request id leaves the seller able to
  redeem only one of the two.
- `to_caip2(network)` gives the CAIP-2 id from any form of a hosted
  network's name: `base-sepolia`, `BASE_SEPOLIA` or `eip155:84532`.
- `fourmica_sdk.amounts`: `parse_amount`, `to_base_units`, `format_units` and
  `resolve_token`, pinned to the same `amounts.vectors.json` as the
  TypeScript SDK.
- `ConfigBuilder.from_env()` reads `FOURMICA_*` variables, and takes a
  mapping to read instead of `os.environ`. The `4MICA_` prefix still works;
  both prefixes set to different values is a `ConfigError`.
- `NetworkInfo` carries the chain id, label, hosted facilitator, explorer and
  native symbol. `DEFAULT_NETWORK` and `resolve_network()` are exported.
- Errors: `TokenNotSupportedError`, `AmbiguousTokenError`,
  `AmountPrecisionError`, `InsufficientBalanceError`, `GasRequiredError` and
  `SpendLimitError`. `AmountZeroError`, `NoWithdrawalRequestedError` and
  `GracePeriodNotElapsedError` are now exported from the package root.

### Changed

- **`client.payment.list_received(cycle_id, limit=None, after=None)` takes a
  cycle and returns a `RecipientGuaranteesPage`**, mirroring `list_issued`.
  It reads core v2.0.0's `/core/recipients/{addr}/guarantees`; it used to read
  `/core/recipients/{addr}/payments`, which core deprecated because nothing
  records those payments any more, so it only ever returned old rows. A
  no-argument call now fails rather than returning that stale list. New:
  `RpcProxy.list_recipient_guarantees(recipient, cycle_id, limit=, after=)`,
  `RecipientGuaranteeInfo` (with `payer` where the payer's item has
  `recipient`) and `RecipientGuaranteesPage`.
- `RpcProxy.list_recipient_payments` still works but warns
  `DeprecationWarning`, as core marks the route deprecated.
- **Removed `RpcProxy.with_admin_api_key` and `ADMIN_API_KEY_HEADER`.** The
  `x-api-key` header it sent is read nowhere in core; suspending a user
  takes a bearer token whose role is `admin`, so pass one with
  `with_bearer_token` or `with_token_provider`.
- **Reverts carry their arguments.** `ContractError` gains `error_name` and
  `error_args` (decoded, keyed by the contract's parameter names), and the
  message shows them: `AlreadyPaid(cycleId=0x…, debtor=0x…)` instead of
  `AlreadyPaid()`. `UnsupportedAssetError.asset` is now the asset the
  contract named, not `"unknown"`, and the class takes the same arguments as
  every other `ContractError`. Every custom error a user-facing Treasury or
  ClearingHouse call can raise is typed after it: new are
  `InvalidSignatureError`,
  `UserShareUnderflowError`, `EscrowUnderflowError`,
  `ReconciliationLossError`, `EthReconciliationLossError`,
  `AuthorizationExpiredError`, `AuthorizationNotYetValidError`,
  `AuthorizationAlreadyUsedError`, `CycleNotFoundError`,
  `InvalidCycleStatusError`, `InvalidProofError`,
  `ExactPaymentRequiredError`, `AlreadyPaidError`, `AlreadyClaimedError`,
  `PaymentWindowElapsedError`, `PaymentFinalityPendingError`,
  `ClaimExceedsFundedLiquidityError`,
  `CycleUnderfundedError`, `ClaimConversionShortfallError`,
  `ResolvedDebitExceedsCommittedError`,
  `ClaimedCreditExceedsCommittedError`, `NativeAssetUnsupportedError` and
  `AuthorizationCycleMismatchError`. A selector in none of the SDK's ABIs
  raises `UnknownRevertError`, as documented, instead of a plain
  `ContractError`.

- **The default network is Base mainnet.** `FourMica.connect()` and
  `ConfigBuilder` with no network named now connect to `base`
  (`https://base.api.4mica.io/`) and its facilitator,
  `https://payment.4mica.io/`, so funds are real. Name `base-sepolia` or
  `ethereum-sepolia` to stay on a testnet.
- The `base` preset now brings the hosted mainnet facilitator,
  `https://payment.4mica.io/`.

- The SDK no longer sets `SSL_CERT_FILE` and `REQUESTS_CA_BUNDLE` in the
  process environment. The chain provider gets certifi's bundle directly.
- `FacilitatorRejectedError(code, message, *, retryable=, transaction=,
  details=)` and `RpcProxy.update_user_suspension(user, *, suspended=)` take
  their flags by keyword.
- `FourMica.settle()` reports SDK errors per position as before, and the
  deposit wait keeps polling through them; any other exception now
  propagates instead of being recorded as a failure or retried until the
  timeout.
- `aiohttp` and `eth-keys`, imported directly, are declared dependencies;
  `typing-extensions`, unused, is not.
- **`ConfigBuilder.network()` also selects the network's hosted
  facilitator**, where one exists. A `Client` built with
  `.network("base-sepolia")` and no `.facilitator_url(...)` used to
  self-fund every operation; its unpinned `send()` now takes the gasless
  route first. `.facilitator_url(...)` still wins, and `.rpc_url(...)`
  clears the default.
- **Core's token list is read strictly.** `SupportedTokenInfo.decimals` is
  an `int`, no longer `Optional`, and a token missing `symbol` or `decimals`
  raises `InvalidParamsError` instead of defaulting. Core always sends both.
- An environment variable set to the empty string now counts as unset.
- `Client.ctx` and `Client.rpc` are public, as in the TypeScript SDK.
- `X402Flow`'s own HTTP client allows 30 seconds, and `FourMica.fetch`'s
  allows five minutes for the answer, in place of httpx's 5-second default.

### Fixed

- **A pending withdrawal is ready by the grace period it was requested
  under.** The Treasury snapshots the grace period into each request and
  finalizes against that; `withdrawals()` and `finalize_withdrawal()` used
  the current `withdrawalGracePeriod()`, so after the period changed they
  reported the wrong `ready_at` and refused, or let through, a finalize the
  contract would not. They now read the stored request through
  `withdrawalRequests(user, asset)`, exposed as
  `client.account.withdrawal_request(asset)` returning a `WithdrawalRequest`
  with its `grace_period` and `ready_at`.
- A bearer token given with any casing of the scheme (`BEARER x`) is sent as
  `Bearer x`. Core strips only `Bearer ` and `bearer `, so it used to refuse
  such a token as invalid.
- The README said the SDK targets core 2.0.0-alpha.4; it needs core v2.0.0.
  It also showed a recipient issuing a guarantee with an ordinary session,
  which core refuses: issuing takes the `guarantee:issue` scope and a caller
  that is the recipient or holds the `facilitator` role.

- Every request to the facilitator now names the client's network
  (`network: "eip155:<chain_id>"`). A facilitator that serves several networks
  routes on it; before, it fell back to its first configured network, so a
  gasless deposit, withdrawal, payment or claim on any other network was sent
  to the wrong chain and failed with `chain_unavailable`.
- The `ethereum-sepolia` preset now brings the hosted testnet facilitator,
  `https://testnet.payment.4mica.io/`, as `base-sepolia` does.
- Self-funded transactions hold up behind an RPC endpoint whose nodes do not
  all see the same block, as a load-balanced public one does:
  - A transaction's nonce is the higher of the node's pending count and one
    past the last nonce this client saw mined. Before, a deposit sent right
    after its approval could be refused with `nonce too low`. A send whose
    outcome is unknown does not move the nonce on.
  - For 30 seconds after one of the wallet's own transactions is mined, the
    next one is simulated, and its gas estimated, at the block that mined it.
    Before, a deposit could be refused with `transfer amount exceeds
    allowance` by a node that had not caught up with the approval. A node that
    does not have that block yet is asked three times, then read at its latest.
    A revert at that block is checked once more at the latest block, so a
    change someone else made since, such as collateral credited by the
    facilitator, does not refuse the send.
- A revert that carries a reason is a `ContractError` that says it:
  `reverted: ERC20: transfer amount exceeds allowance`, where it was the
  exception's raw tuple. Aave's numeric reasons are spelled out, e.g.
  `reverted: 51 (Aave: supply cap exceeded)`.
- Self-funded transactions on a chain with a base fee are priced as EIP-1559
  transactions that offer up to twice the current base fee plus the node's
  suggested tip; the chain still charges only the base fee and the tip.
  Before, they offered exactly the node's current gas price, so a base fee
  that rose before the transaction was mined left it pending, the call raised
  `TransactionOutcomeUnknownError` after 60 seconds, and every later
  transaction from the wallet queued behind it. A chain without a base fee is
  priced as before.
- The facilitator is given 120 seconds to answer, up from 30, and 10 seconds
  to accept the connection. A wallet's first gasless deposit makes the
  facilitator send two transactions and wait for both; on Ethereum's 12-second
  blocks that could pass 30 seconds and raise `OutcomeUnknownError` for a
  deposit that went through. An error from `httpx` that carries no text, as a
  read timeout does, now names its type: `facilitator request failed:
  ReadTimeout`.
- Integers above `2**256 - 1`, negative ones and `True`/`False` are refused
  wherever a u256 is read, including deposit and withdrawal amounts, where
  a negative amount is now an `InvalidParamsError` rather than
  `AmountZeroError`.
- Validation params that are not hex raise `ValidationError`, so an x402
  offer carrying them is refused as an `X402Error` instead of escaping as a
  bare `ValueError`.
- `examples/payer_quickstart.py` and `examples/recipient_quickstart.py` used
  the 1.x API and failed on import; they use `new_payment`, `sign_request`
  and `issue_guarantee`.
- **An x402 v2 payment echoes `extra` as the seller advertised it.** An
  advertised `extra: {}` was dropped from `accepted`, which the upstream
  TypeScript seller middleware refuses as "No matching payment
  requirements". `PaymentRequirementsV2.to_payload()` now keeps it.
- **Payer signatures are sent in the form core and the facilitator
  accept**: `v` of 27 or 28 and a low `s`. A remote signer answering with
  `v` of 0 or 1 had every payment refused.
- **A sponsored request the facilitator already broadcast is never resent
  self-funded.** `settlement_pending`, `invalid_transaction_state` and
  `duplicate_in_flight` used to trigger the self-funded fallback on
  withdrawals, claims and payments. `FacilitatorRejectedError` now carries
  the facilitator's `transaction` and `details`.
- A connect timeout to the facilitator is "never sent", not "outcome
  unknown", so the self-funded fallback applies.
- A facilitator that sponsors no gas is reported in its own words instead of
  "no facilitator configured".
- `rpc.health()` returns an unhealthy core's report instead of retrying and
  raising on its 503.
- Self-funded transactions are sent one at a time, so two started together
  no longer share a nonce.
- `deposit.of()` and `withdraw.request()` refuse a float amount instead of
  truncating it, and a bool instead of reading `True` as one base unit.
- A 65-byte signature from a remote signer that cannot be one (`r` or `s`
  outside the curve order, or `v` other than 0, 1, 27 or 28) raises
  `SigningError`. An `s` above the order used to escape as `OverflowError`.
  So does an answer that is not hex or not 65 bytes long, which used to be
  sent as it was for the server to refuse.
- A `wallet_private_key` and an `evm_signer` for two different accounts are
  refused at connect: payments were signed by one and transactions sent by
  the other.
- `repr(Config)` no longer shows the private key or bearer token.
- **A transaction the wallet sent itself whose fate is unknown is no longer
  reported as failed.** A broadcast that got no usable answer (a timeout, a
  dropped connection, a 5xx or 408, a JSON-RPC internal error), or a receipt
  that did not come in time, raises `TransactionOutcomeUnknownError` with
  its `stage` and, once the node accepted it, its `tx_hash`. It used to be a
  `ContractError`, which invited a retry that could send it twice. It
  extends `OutcomeUnknownError`, so one `except` covers sponsored and
  self-sent transactions alike. An approval whose outcome is unknown is no
  longer reset to zero and sent again.

## 2.0.0a1 - Unreleased

Ground-up rewrite for the settlement-cycle protocol, mirroring the Rust SDK
2.0 architecture. Development moved from the standalone `py-sdk-4mica`
repository into the `4mica` monorepo (`packages/sdk-python`); the PyPI name
(`sdk-4mica`) and import name (`fourmica_sdk`) are unchanged.

### Breaking

- **The tab model is gone**, matching its removal from the core service.
  Everything tab-shaped was deleted: `create_tab`, `pay_tab`, `list_tabs`,
  settled-tabs / pending-remunerations / collateral-events queries,
  `remunerate`, `TabInfo`, `GuaranteeInfo`, `TabPaymentStatus`, and the
  `tabEndpoint` step of the x402 flow.
- **`UserClient` / `RecipientClient` are replaced by capability sub-clients**:
  `client.payment`, `client.settlement`, `client.deposit`, `client.withdraw`,
  `client.account`, `client.tokens`. Intents build up and a terminal runs them
  (`client.deposit.of(asset, amount).self_funded().send()`).
- **`Client.new` is now `Client.connect(cfg)`**. The Ethereum provider is
  constructed lazily on first chain access, so signing-only clients need no
  Ethereum RPC endpoint.
- **Checkpointed guarantees** (core 2.0.0-alpha.4), matching the Rust SDK.
  Guarantee claims, BLS certificates, EIP-191 signing and guarantee versions
  are gone, and with them `PaymentGuaranteeRequestClaims`,
  `PaymentGuaranteeClaims`, `BLSCert`, `PaymentSignature`, `SigningScheme`,
  `GuaranteeVersionDomain`, `GUARANTEE_CLAIMS_VERSION`,
  `encode_guarantee_claims` / `decode_guarantee_claims`, `PaymentSigner` and
  `bls_utils`.
  - A payer builds a `PaymentRequestPayload` with `payment.new_payment`,
    scoped to the asset's active settlement cycle (`cycle_id`, bytes32) with
    a random `req_id` and `salt`, and signs it with `payment.sign_request`.
    The signed struct is the ClearingHouse's `PaymentAuthorization`, under the
    `4micaClearingHouse` domain; the recipient and any
    `ValidationRequirement` are bound through a salted recipient commitment.
  - `payment.issue_guarantee(request)` returns a `GuaranteeReceipt`: the
    `GuaranteeV1` bytes the GuaranteeRegistry verifies, with the operator's
    ECDSA signature under the `4micaGuaranteeRegistry` domain.
    `payment.verify_guarantee(receipt)` checks it offline and returns the
    `Guarantee`; `verify_guarantee_receipt` does the same without a client.
  - `CorePublicParameters` lost `public_key`, `supported_guarantee_versions`,
    `guarantee_domain_separator` and `guarantee_domains`, and gained
    `guarantee_signer`, `guarantee_registry_address`, `clearing_house_address`
    and `supported_payment_payload_versions`. Connecting reads nothing from
    the chain.
  - `X402Flow.sign_payment` / `sign_payment_v2` no longer take
    `user_address`; `FlowSigner` is now `new_payment` + `sign_payment`.
    `X402SignedPayment.payload` is the `PaymentRequest` (its `signature`
    field is gone) and `SettlementReceipt.certificate` became `receipt`.
- **The Treasury replaced Core4Mica's Aave accounting** with pool shares and a
  pluggable ERC-4626 strategy. `StablecoinPosition` swapped the scaled-balance
  and aToken fields for `user_shares`, `total_user_shares`,
  `protocol_shares`, `pool_shares`, `pool_assets` and `strategy`.
  `StablecoinWithdrawShortfallError` and `AaveNotConfiguredError` became
  `InsufficientLiquidityError`, and deposits can now fail with
  `DepositsDisabledError`, `StablecoinDepositsDisabledError`,
  `PoolInsolventError` or `PausedError`. The ABI is vendored as
  `treasury.json`, and `clearing_house.json` is refreshed alongside it (both
  from 4mica-core `67d20e9`).
- `AddressMismatchError` names the `payer` (was `claims_user`).
  `InvalidCertificateError`, `CertificateMismatchError`,
  `GuaranteeDomainMismatchError`, `UnsupportedGuaranteeVersionError` and
  `VerificationError` were removed.
- **x402**: scheme is exactly `4mica-credit`; `req_id` is a random 32-byte
  value; `/settle` sends `{x402Version, paymentPayload (object),
  paymentRequirements}` — the `paymentHeader` field is gone.
- **Facilitator responses follow x402** (needs a facilitator with #113).
  `FacilitatorRejectedError.code` is the facilitator's snake_case reason
  (`invalid_signature`, `rate_limited`, `permit2_allowance_required`, …)
  instead of a SCREAMING_CASE code, and `retryable` and the EIP-2612 nonce are
  read from `extra`. `SettlementReceipt` reads the guarantee receipt from
  `extra.receipt`, renames `tx_hash` to `transaction` and `network_id` to
  `network`, splits `error` into `error_reason` and `error_message`, and adds
  `payer`, `retryable` and `details`.
- Admin API-key management methods were removed (the routes no longer exist).
- The public-RPC fallback (`resolve_public_rpc_url`) was removed; the Ethereum
  endpoint comes from config or from core's public parameters.
- `requires-python` is now `>=3.10` (1.x claimed 3.9 but used 3.10 syntax).

### Added

- **Facilitator-sponsored gasless routes** across deposits, withdrawals and
  clearing settlement: `gasless()`, `eip3009()`, `permit2()` (with
  `sponsor_approval()`) route pins, offline `sign()` terminals producing
  self-contained authorizations (`ReceiveAuthorization`,
  `Permit2Authorization`, `WithdrawalRequestAuthorization`,
  `WithdrawalCancelAuthorization`), `authorization(...)` to redeem one signed
  elsewhere, and `verify()` preflights. Auto `send()` prefers gasless and
  falls back to self-funding only when the rejection does not name the
  request; unknown outcomes are never retried. Facilitator rejections carry
  their reason verbatim; `permit2_allowance_required` surfaces as
  `Permit2AllowanceRequiredError` with the EIP-2612 nonce when the approval
  can be sponsored. Configure with `facilitator_url` /
  `4MICA_FACILITATOR_URL`.
- Authorization digests in `fourmica_sdk.digest` (EIP-3009, Permit2,
  EIP-2612, withdrawal request/cancel), pinned against the deployed Base
  Sepolia USDC and Permit2 domain separators; `EvmSigner` grew a `sign_hash`
  method to sign them.
- Settlement-cycle clearing: `client.settlement.pay(cycle_id)` /
  `claim(cycle_id)` builders with `action()`, `self_funded().approve()` and
  `send()`; `RpcProxy.get_clearing_participant_proof` /
  `get_clearing_settlement_action`; ClearingHouse contract support
  (`payNetDebit`, `claimNetCreditFor`).
- Account reads: `assets()`, `principal_balance`, `withdrawable_balance`,
  `stablecoin_position`, `asset_balance`.
- `SupportedTokenInfo.domain_separator`, relayed by core for gasless signing.
- Typed contract reverts (`AmountZeroError`, `InsufficientAvailableError`, …)
  and a reworked exception taxonomy mirroring the Rust SDK's error enums.
- Checkpoints: `payment.checkpoint_active_cycle(asset)` and
  `checkpoint_cycle(asset, cycle_id)` sign and submit the checkpoint covering
  a payer's outstanding payments, retrying once when a payment lands
  mid-checkpoint. Core's batch is checked first, and nothing is signed over a
  payment the payer did not sign, a forged previous checkpoint, a payment
  already covered or counted twice, or another cycle or asset
  (`UntrustedCheckpointBatchError`). Also `active_cycle`, `checkpoint_batch`,
  `checkpoint_batch_for_cycle`, `submit_checkpoint`, and the matching
  `RpcProxy` calls.
- Core's coded refusals arrive typed with their details:
  `CheckpointRequiredError`, `CheckpointMismatchError`, `CycleMismatchError`,
  `FutureTimestampError`, `StaleTimestampError`,
  `TimestampNotPastCutoffError`, all `CoreRefusalError` (a `PaymentError` and
  an `RpcError`). `RpcError` carries `code` and `details` for every coded
  refusal.
- Payments are stamped by core's clock as it last reported it, kept inside
  the cycle they are signed for, and held past the payer's latest checkpoint
  cutoff. A cycle is reused until its period ends or core refuses it.
- Golden-vector tests against core's `checkpoint_vectors.json` and
  `guarantee_vectors.json` (shared with the Solidity suites) and the Rust
  SDK's `digest_vectors.json`, plus a port of the Rust SDK's refusal tests.

### Packaging

- Proper `[build-system]` (hatchling). Dropped the unused `pydantic` and
  `websockets` pins, the phantom `[bls]` extra, and `py-ecc` (no BLS left to
  verify). `requirements*.txt` replaced by `uv.lock`.
