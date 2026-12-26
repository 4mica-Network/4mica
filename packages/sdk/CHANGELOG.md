# @4mica/sdk

## 2.7.0

### Minor Changes

- 63f57f4: The MPP payment method is now named `clearing`. It was `credit`.

  `@4mica/mpp` sends `method="clearing"` in challenges and receipts, and exports
  `clearing` from `@4mica/mpp/server` and `@4mica/mpp/client` in place of
  `credit`. Replace `credit.charge(...)` with `clearing.charge(...)`.

  `@4mica/sdk` adds `MPP_METHOD_CLEARING` and pays a challenge under either name,
  so a buyer on this version still pays a seller that has not been updated.
  `4mica fetch` and `4mica mcp call` do the same. A seller on this version is
  not payable by `@4mica/sdk` 2.6.0 or `@4mica/cli` 0.9.1 and earlier.

  The x402 scheme name, `4mica-credit`, is unchanged.

## 2.6.0

### Minor Changes

- 35d775c: `client.fetch` and `client.callTool` pay Machine Payments Protocol sellers that
  offer the `credit` method, under the same spend limits as x402. `protocols`
  now defaults to `["x402", "mpp"]`; pass `["x402"]` to keep to x402.

  `MppFlow` signs a `credit` charge for a challenge, and `parseChallenges`,
  `serializeCredential`, `parseReceipt` and `creditReqId` read and write the
  `Payment` headers for code that sends requests another way.

  A custom `PaymentProtocol` now names its transports in `transports`, with one
  for `http` and one for `mcp`.

### Patch Changes

- 5942534: A sponsored withdrawal, claim or payment that the facilitator already
  submitted is no longer sent a second time, self-funded. On withdrawals,
  `settlement_pending`, `invalid_transaction_state` and `duplicate_in_flight`
  used to start the self-funded fallback, and on claims and payments
  `duplicate_in_flight` did. Each now surfaces as a `FacilitatorRejectedError`,
  as it does in the Python SDK.

## 2.5.0

### Minor Changes

- a1b2cfe: `client.fetch(url, { signIn: true })` tells the seller which wallet is calling,
  from the first request, with x402's `SIGN-IN-WITH-X` header. It is a signed
  message, not a payment. A signature is reused for its site for 2 minutes. A
  redirect to another site stops the request with `SignInRedirectError`, before
  anything is paid. Off by default, since it shows the seller the wallet's
  address.

  `signInHeader(signer, url)` makes the header for requests sent another way,
  and `fetchSignedIn(fetch, request)` sends one without following a redirect to
  another site.

## 2.4.0

### Minor Changes

- 330091c: Ethereum mainnet (`eip155:1`) is live, and the `ethereum` network now brings its hosted facilitator, `https://payment.4mica.io/`, as `base` does. Deposits, withdrawals, and cycle payments of ERC-20 tokens on Ethereum go gasless by default; before, the SDK had no facilitator for Ethereum and every action there was self-funded.
- 51cdf7b: `FourMica.callTool(mcpClient, call)` calls an MCP tool and pays it
  like `fetch` pays a url when it asks over x402, within the same spend limits;
  `paymentFor(result)` says what was paid. The SDK does not depend on the MCP
  SDK: any client with its `callTool` works. A payment the seller refuses for
  something the payer can fix, such as a checkpoint core wants, is fixed and
  paid once more, as `fetch` does.

  `PaymentProtocol` now reads and writes plain objects, and a new
  `PaymentTransport` carries them over HTTP or MCP.

## 2.3.0

### Minor Changes

- b2ac8f2: Withdrawals can name who is paid. The Treasury's `requestWithdrawalTo` records a payout address with the request, and finalization pays it whoever submits.

  - **SDK**: `client.withdraw.requestTo(asset, amount, recipient)` with the same routes as `request` (gasless through the facilitator's `requestTo` action, or self-funded), `WithdrawalRequestToAuthorization`, `digestForRequestWithdrawalTo` and `sig.requestWithdrawalToAuthorization`. `FourMica.withdraw(amount, { to })` does the same from a session. `WithdrawReceipt` and `WithdrawResult` carry `recipient`, and every `PendingWithdrawal` says where it pays; on a Treasury without the `withdrawalRecipient` view that is the wallet itself.
  - **SDK**: `WithdrawalAlreadyRequestedError` for a second request while one is pending, which newer Treasuries refuse instead of overwriting the first.
  - **SDK**: contract ABIs refreshed to 4mica-core `ed150a6`. `ClaimExceedsFundedLiquidity` and `UserShareUnderflow`, which the new ABIs drop, are still decoded for contracts deployed before.
  - **CLI**: `4mica withdraw <amount> --to <address>`. The address is shown in the preview and the confirmation; `4mica withdrawals` and `withdrawals finalize` show it when a pending withdrawal pays an address other than the wallet.

## 2.2.0

### Minor Changes

- ff231a7: **`FourMica#fetch` recovers from refusals the payer can fix.** When the seller
  refuses a payment because core wants a checkpoint, or the payment carried a
  stale cycle or clock, or it came before a checkpoint cutoff, `fetch` fixes it
  and pays once more, under the refused payment's request id, so the seller can
  redeem only one of the two. Anything else still comes back as the 402.

  `recoverRefusedPayment` and its `RecoveringPayer` and `PaymentRefusal` types
  are exported, moved from `@4mica/x402`, for callers that sign payments
  themselves.

## 2.1.0

### Minor Changes

- 6e02c2d: `resource()` now returns `assetDecimals` on the listing or agent: the decimals of the token its price is in, or `null` before it has a network. Sellers price x402 routes with `toBaseUnits(priceAmount, assetDecimals)`, since `priceAmount` is in display units and x402 prices in base units, and pass `assetDecimals` to `paymentFromHeader`.
- d401de7: `@coinbase/cdp-sdk` is now an optional peer dependency. It used to be an
  optional dependency, so every install of `@4mica/sdk`, and of `@4mica/cli`,
  brought it and its own dependencies along, although only `createCdpAccount`
  uses it. Those include `zod` 3, which has an open advisory
  (GHSA-mrhx-c7xc-m3w5) and no fixed 3.x release.

  If you call `createCdpAccount`, add the package to your project:

  ```bash
  npm install @coinbase/cdp-sdk
  ```

  Without it, `createCdpAccount` throws a `ConfigError` that says so. Nothing
  else in the SDK changes.

- e6a3302: **The default network is Base mainnet.** `FourMica.connect()` and
  `ConfigBuilder` with no network named now connect to `base`
  (`https://base.api.4mica.io/`) and its facilitator,
  `https://payment.4mica.io/`, so funds are real. Name `base-sepolia` or
  `ethereum-sepolia` to stay on a testnet. `DEFAULT_NETWORK` is now `"base"`.

  - New `ethereum` preset: Ethereum mainnet (`eip155:1`), core at
    `https://ethereum.api.4mica.io/`. It has no hosted facilitator yet, so
    everything on it is self-funded.
  - The `base` preset now brings the hosted mainnet facilitator,
    `https://payment.4mica.io/`, as the Sepolia presets bring
    `https://testnet.payment.4mica.io/`. Passing `facilitatorUrl`, or `rpcUrl`
    for a self-hosted core, still overrides it.

- f13fffc: `FourMica`: a short way in. Connect once, then deposit, pay and withdraw with
  amounts written the way people write them.

  ```ts
  await using client = await FourMica.connect({
    privateKey,
    network: "base-sepolia",
  });
  await client.deposit("5 USDC");
  const res = await client.fetch("https://api.example.com/data");
  ```

  - `FourMica.connect({ privateKey | signer | env, network?, rpcUrl?,
facilitatorUrl?, spend?, protocols? })`. Each network the session touches gets
    its own `Client`, connected on first use; `close()` (or `await using`) closes
    them all. `await client.lowLevel(network?)` hands over the `Client` for
    anything the facade does not cover.
  - `deposit("5 USDC")` resolves the asset against core's token list, checks the
    wallet before anything is signed, goes gasless where it can, and resolves once
    core counts the collateral. After `timeoutMs` it returns `status: "pending"`
    rather than throwing, since the money has moved; `wait: "mined"` skips the
    wait, `gas: "self"` approves and sends the wallet's own transaction.
  - `balance()`, `withdraw()`, `withdrawals()`, `finalizeWithdrawal()` (checked
    against the grace period first) and `cancelWithdrawal()`.
  - `fetch()` pays a 4Mica x402 402 within spend limits (default `perPayment:
"1 USDC"`; a payment is only allowed in an asset a `perPayment` entry names)
    and retries once. `paymentFor(response)` says what was paid.
  - Amounts are decimal strings only, `"5 USDC"` or `{ amount, asset }`: numbers
    and bigints are refused, and more decimals than the token has is an error,
    never rounded.

  Shared pieces, also usable without the facade:

  - `@4mica/sdk/amounts` (`parseAmount`, `toBaseUnits`, `formatUnits`,
    `resolveToken`) and `@4mica/sdk/networks` (`NETWORKS`, `resolveNetwork`,
    `DEFAULT_NETWORK`) import nothing, so they can be used without bundling viem.
    `networks.json` is the single network list; `NetworkInfo` gains `chainId`,
    `label`, `facilitatorUrl`, `explorerUrl`, `nativeSymbol` and `testnet`.
  - New errors: `TokenNotSupportedError`, `AmbiguousTokenError`,
    `AmountPrecisionError`, `InsufficientBalanceError`, `GasRequiredError`,
    `SpendLimitError`.
  - `ContractGateway` gains `erc20Balance`, `nativeBalance` and
    `withdrawalGracePeriod`.

  Behaviour changes:

  - `ConfigBuilder.network(...)` now also selects the network's hosted
    facilitator (Base Sepolia's `https://testnet.payment.4mica.io/`) unless
    `facilitatorUrl(...)` sets one, so deposits and withdrawals on Base Sepolia go
    gasless by default. `rpcUrl(...)` drops it again.
  - `fromEnv` also reads `FOURMICA_*` (a shell cannot `export` a name starting
    with a digit). The `4MICA_*` names still work; setting both prefixes of one
    variable to different values is a `ConfigError`.
  - `SupportedTokenInfo.decimals` is required, and a token list missing a token's
    `symbol` or `decimals` is an `InvalidParamsError` instead of being passed on
    half-filled. Core always sends both.
  - The build now splits shared code into chunks, so an error thrown through one
    entry point (`@4mica/sdk/amounts`) is `instanceof` the class exported by
    another (`@4mica/sdk`).

- 6e02c2d: `parseSettlement(settlement)` in `@4mica/sdk/app` reads an x402
  `onAfterSettle` context into what `reportPayment` takes: `reqId`,
  `payerAddress`, the amount in the asset's base units, and the guarantee
  receipt as `guaranteeClaims` and `guaranteeSignature`. Sellers no longer cast
  the payment payload or the settle result themselves.
- fac2a02: **`payment.listReceived` reads what core records now.** It called core's
  `GET /core/recipients/{r}/payments`, which core has deprecated: nothing
  records the payments it lists any more, so it only returned old rows. It now
  reads `GET /core/recipients/{r}/guarantees` and takes the cycle to list, the
  same way `listIssued` does:

  ```ts
  const page = await client.payment.listReceived(cycleId, { limit, after });
  ```

  `cycleId` is the cycle's on-chain `bytes32` id (`cycleId` on a position or on
  `payment.activeCycle(asset)`), and the page is a `RecipientGuaranteesPage`:
  `cycleId`, `cycleIdText`, `assetAddress`, `recipient`, `guarantees`
  (`RecipientGuaranteeInfo`: `guaranteeId`, `payer`, `reqId`, `amount`,
  `timestamp`, `status`) and `nextCursor`. **This changes the signature on
  purpose**: a call with no arguments is now a type error rather than a list
  that silently stopped growing.

  On `RpcProxy`, `listRecipientGuarantees(recipient, cycleId, page?)` is new.
  `listRecipientPayments` and `RecipientPaymentInfo` stay, as core still serves
  the route, and are marked `@deprecated`.

  `cycleIdFromText(text)` derives a cycle's on-chain id from its text id
  (`<asset address>:<period start>`), as core does: keccak256 of the text. It
  throws a `ValidationError` for anything core does not write: an asset that is
  not 40 lowercase hex digits, or a start with a sign, a leading zero, or past
  an i64. `isCycleIdText(text)` checks the same.

  **Migrating from 2.0:** replace `client.payment.listReceived()` with
  `client.payment.listReceived(cycleId, { limit, after })` and read
  `page.guarantees`, following `page.nextCursor`. `cycleId` is a position's
  `cycleId` or `(await client.payment.activeCycle(asset)).cycleId`. Code that
  calls `rpc.listRecipientPayments` keeps working, with a deprecation warning
  from your editor.

  `X402Flow.signPayment` and `signPaymentV2` take `{ reqId }`, to sign a retry
  of a refused payment under the refused one's request id, as the Python SDK's
  `sign_payment(req_id=)` does.

- 6e02c2d: `toCaip2(network)` resolves a shorthand (`"base-sepolia"`), the app API's enum
  (`"BASE_SEPOLIA"`, as `resource()` returns it) or a CAIP-2 id to the CAIP-2 id
  x402 middleware takes, and throws `InvalidParamsError` for an unknown network.
  It replaces `NETWORKS[fromAppNetwork(network)].caip2` and its type cast.
- c60bf35: **A transaction the wallet sends itself is no longer reported as failed when
  its outcome is unknown.** Until now a deposit, withdrawal, approval, cycle
  payment or claim whose broadcast got no answer from the chain's node came
  back as a `ContractError` ("deposit failed: the request took too long"), and
  one whose receipt did not arrive in time as a raw viem error. Both read as
  "nothing happened", and running the call again could send it twice.

  They now throw `TransactionOutcomeUnknownError`, which extends
  `OutcomeUnknownError`, so one `instanceof OutcomeUnknownError` check covers a
  sponsored action and a self-funded one:

  - `stage: "broadcast"`: handed to the node, and no usable answer came back (a
    timeout, a dropped connection, a gateway's 5xx, an HTTP 408, a JSON-RPC
    internal error). There is no hash.
  - `stage: "receipt"`: accepted by the node, as `txHash`, and its receipt was
    not seen in time.

  A refusal is still a `ContractError`: any other JSON-RPC error from the node,
  any other HTTP 4xx, or a failure before the broadcast means nothing was sent.
  `approveErc20` no longer follows an approval that may be out with a reset and
  a second approval.

  **A cycle payment or claim that would revert is no longer sent.** Both carry
  a fixed gas limit, so nothing estimated them, and a claim on a cycle that was
  not funded yet was mined as a revert at the wallet's expense. The wallet's
  own `payNetDebit` and `claimNetCreditFor` are now run against the chain
  first, and a revert comes back as its typed `ContractError` with nothing
  sent.

  If you matched these cases as `ContractError`, or by viem's
  `WaitForTransactionReceiptTimeoutError`, match `OutcomeUnknownError` instead.

  **Positions and settling.** Core now lists what a wallet can still settle
  (4mica-core #185), so a cycle id no longer has to be known in advance:

  - `client.positions()` lists what the wallet still owes and is still owed:
    one entry per asset and settlement cycle, with the amount and both
    deadlines.
  - `client.settle()` pays every open debit and claims every open credit, and
    returns one result per position (`"settled"`, `"skipped"`, `"failed"` or
    `"unknown"`). One that fails does not stop the others. `{ only: "pay" }` or
    `{ only: "claim" }` settles one side. A debit the wallet pays with its own
    transaction is approved first when the ClearingHouse may not pull the token
    yet, as a deposit is.
  - On the low-level `Client`: `settlement.positions()`, and
    `payment.listIssued(cycleId, { limit, after })` for the guarantees the
    wallet issued in a cycle, a page at a time.
  - On `RpcProxy`: `listParticipantPositions` and `listPayerGuarantees`, with
    the models `ClearingPosition`, `PayerGuaranteesPage`, `PayerGuaranteeInfo`
    and `GuaranteeStatus`.

  These need a core that serves the two routes; an older one answers 404.

### Patch Changes

- e6a3302: Every request to the facilitator now names the client's network
  (`network: "eip155:<chainId>"`). A facilitator that serves several networks
  routes on it; before, it fell back to its first configured network, so a
  gasless deposit, withdrawal, payment or claim on any other network was sent to
  the wrong chain and failed with `chain_unavailable`.

  The `ethereum-sepolia` preset now brings the hosted testnet facilitator,
  `https://testnet.payment.4mica.io/`, so deposits, withdrawals and settlement
  there are gasless by default, as on Base Sepolia.

- e6a3302: Self-funded transactions hold up behind an RPC endpoint whose nodes do not all
  see the same block, as a load-balanced public one does.

  - A transaction's nonce moves on from the last one the node accepted, even if
    the node that answers the next count has not seen it yet. Before, a deposit
    sent right after its approval could be refused with `nonce too low`. A send
    that fails before the broadcast gives its nonce back, and after a receipt
    that never came the count is read from the node again.
  - A send that would revert is tried again, up to three times over a second,
    when one of the wallet's own transactions was mined in the last 15 seconds.
    Before, a deposit could be refused with `transfer amount exceeds allowance`
    by a node that had not caught up with the approval. Nothing is broadcast
    until a try passes, and a revert at any other time is reported at once.
  - A revert that carries a reason now says it: `deposit failed: reverted:
ERC20: transfer amount exceeds allowance`, where it read `reverted with
Error`. Aave's numeric reasons are spelled out, e.g. `reverted: 51 (Aave:
supply cap exceeded)`.

- fac2a02: **`withdrawals()` says when a withdrawal can really be finalized.** `readyAt`
  was the request's time plus the Treasury's current grace period, but the
  Treasury stores the grace period with each request and finalizes against that
  one. After the grace period changed, `readyAt` and `ready` were wrong, and
  `finalizeWithdrawal` either refused a withdrawal that was ready or tried one
  the Treasury refused with `GracePeriodNotElapsed`. Both now read the stored request
  (`withdrawalRequests(user, asset)`), also exposed as
  `gateway.withdrawalRequest(asset)`.

  **More reverts are typed.** A claim on a cycle that is not fully funded yet,
  the usual reason a claim is early, now throws `CycleUnderfundedError` (with
  `.available` and `.required`) instead of a plain `ContractError`. Also new:
  `ClaimedCreditExceedsCommittedError`, `ResolvedDebitExceedsCommittedError`,
  `ClaimConversionShortfallError`, `NativeAssetUnsupportedError`,
  `InvalidSignatureError`, `ReconciliationLossError`,
  `EthReconciliationLossError` and `UserShareUnderflowError`. Each extends
  `ContractError`.

  A payment or claim moves escrow through the Treasury, and a Treasury error
  raised inside it, such as `EnforcedPause` or `EscrowUnderflow`, used to come
  back as `UnknownRevertError`. It now decodes to its typed error too.

## 2.0.0

### Major Changes

- bcc328f: Breaking: `@4mica/sdk/server` and its `createPaywall` are removed, along with
  the `@4mica/sdk-express`, `-hono`, `-next`, `-node` and `-deno` packages built
  on it. Charge for a route with `@4mica/x402`'s Express middleware instead.
  `parsePaymentHeader` moves to the main entry; the base64 helpers are no longer
  exported.
- bcc328f: Checkpointed guarantees (core 2.0.0-alpha.4), matching the Rust and Python
  SDKs.

  - Payers build a `PaymentRequestPayload` with `client.payment.newPayment`,
    scoped to the asset's active settlement cycle (read from core and cached
    until its period ends or core refuses it) and stamped by core's clock. It
    is signed as an EIP-712 `PaymentAuthorization` under the
    `4micaClearingHouse` domain, with the recipient and any
    `ValidationRequirement` bound through a salted recipient commitment.
    `PayerSigner` signs it as typed data, so JSON-RPC and browser wallets work.
  - `issueGuarantee(request)` returns a `GuaranteeReceipt` — the `GuaranteeV1`
    bytes the GuaranteeRegistry verifies, signed by the operator with ECDSA
    under the `4micaGuaranteeRegistry` domain. `verifyGuarantee(receipt)` checks
    it offline and returns the `Guarantee`; `verifyGuaranteeReceipt` does the
    same without a client.
  - Checkpoints: `checkpointActiveCycle(asset)` and `checkpointCycle(asset,
cycleId)` sign and submit the checkpoint covering a payer's outstanding
    payments, retrying once when a payment lands mid-checkpoint. Core's batch
    is checked first; nothing is signed over a payment the payer did not sign,
    a forged previous checkpoint, a payment already covered or counted twice,
    or another cycle or asset (`UntrustedCheckpointBatchError`). Also
    `activeCycle`, `checkpointBatch`, `checkpointBatchForCycle`,
    `submitCheckpoint`, and the matching `RpcProxy` calls.
  - Core's coded refusals arrive typed with their details:
    `CheckpointRequiredError`, `CheckpointMismatchError`, `CycleMismatchError`,
    `FutureTimestampError`, `StaleTimestampError`,
    `TimestampNotPastCutoffError`, all `CoreRefusalError`s extending `RpcError`.
    `RpcError` carries `code` and `details`.
  - Breaking: BLS certificates, EIP-191 signing and guarantee versions are gone —
    `BLSCert`, `PaymentGuaranteeRequestClaims`, `PaymentGuaranteeClaims`,
    `SigningScheme`, `PaymentSignature`, `PaymentSigner`,
    `encodeGuaranteeClaims`/`decodeGuaranteeClaims`, the claims typed-data
    helpers, `GUARANTEE_CLAIMS_VERSION`, and the BLS error classes.
    `CorePublicParameters` swapped `publicKey` and the guarantee-domain fields
    for `guaranteeSigner`, `guaranteeRegistryAddress`, `clearingHouseAddress`
    and `supportedPaymentPayloadVersions`; connecting reads nothing from the
    chain. The `@noble/curves` dependency is dropped.
  - Breaking (x402): `X402Flow.signPayment(requirements)` and
    `signPaymentV2(paymentRequired, accepted)` no longer take a user address;
    `FlowSigner` is `newPayment` + `signPayment`. The envelope's payload is
    `{ payload: { version: "v1", ... }, signature }`; `X402SignedPayment` gains
    `request` and loses `signature`; `SettlementReceipt.certificate` became
    `receipt`.
  - Breaking (facilitator): responses follow x402 (needs a facilitator with
    #113). `FacilitatorRejectedError.code` is the facilitator's snake_case
    reason (`invalid_signature`, `rate_limited`, `permit2_allowance_required`,
    …) instead of a SCREAMING_CASE code, and `retryable` and the EIP-2612 nonce
    are read from `extra`; the exported `NAMES_THE_*` sets and
    `rejectionError(payload, reason, message)` follow. `SettlementReceipt`
    reads the receipt from `extra.receipt`, renames `txHash` to `transaction`
    and `networkId` to `network`, splits `error` into `errorReason` and
    `errorMessage`, and adds `payer`, `retryable` and `details`.
  - Breaking (app): `paymentFromHeader` reads the new envelope. When reporting a
    payment, send the receipt as `guaranteeClaims` and its signature as
    `guaranteeSignature`.
  - Breaking (contracts): `core4micaAbi` is replaced by `treasuryAbi`.
    `StablecoinPosition` reports `userShares`, `totalUserShares`,
    `protocolShares`, `poolShares`, `poolAssets` and `strategy`;
    `StablecoinWithdrawShortfallError` and `AaveNotConfiguredError` became
    `InsufficientLiquidityError`, joined by `PoolInsolventError`,
    `DepositsDisabledError`, `StablecoinDepositsDisabledError` and
    `PausedError`; `EscrowScaledUnderflowError` is `EscrowUnderflowError`.

- 34eada6: TypeScript SDK 2.0: settlement cycles and the tab-free protocol.

  - `Client.new(cfg)` → `await Client.connect(cfg)`; the client is now six
    capability sub-clients (`deposit`, `withdraw`, `payment`, `settlement`,
    `account`, `tokens`) with intent-builder terminals, replacing
    `client.user` / `client.recipient`.
  - The EIP-712 request domain now includes `verifyingContract` and the claims
    collapse to a single V1 class with an optional nested
    `ValidationRequirement` — the flat V2 validation-policy claims, the local
    hash derivation, and `PaymentGuaranteeRequestClaimsV2` are gone. Digests are
    pinned by the golden vectors shared with the Rust, Python, and Solidity
    suites.
  - x402 is tab-free: `requestTab` / `TabResponse` / `extra.tabEndpoint` are
    removed, each payment mints a random 32-byte `reqId` locally, the scheme is
    strictly `4mica-credit`, `/settle` takes the envelope object (no
    `paymentHeader`), and settlement results are typed `SettlementReceipt`s
    (failures are HTTP 200 + `success: false`).
  - `PaywallConfig` loses its required `tabEndpoint`; validation gating is
    advertised via `extra.validation`.
  - `verifyGuarantee` now BLS-verifies certificates against the operator key.
  - Removed dead surface: admin API-key management, `markDefaulted`, and the
    public-RPC fallback. Transport errors are typed `RpcError`s; GETs retry on
    429/5xx, POSTs never do; connecting stays unauthenticated until the public
    parameters resolve.

### Minor Changes

- 8998b02: Contract ABI refresh and typed reverts (Cycle 3 of the TypeScript SDK 2.0
  series).

  - `core4micaAbi` / `clearingHouseAbi` are now generated from the monorepo's
    `contracts/abi/*.json` (the same forge artifacts the Python SDK vendors) by
    `scripts/refresh-abis.sh`, and a test pins them to that source. The tab-era
    entries (`remunerate`, `payTabInERC20Token`, …) are gone; every current
    function and revert error is present, so reverts decode by name.
  - New typed reverts: `AuthorizationExpiredError`,
    `AuthorizationNotYetValidError`, `AuthorizationAlreadyUsedError`,
    `EscrowScaledUnderflowError`, and the ClearingHouse family
    (`InvalidProofError`, `CycleNotFoundError`, `InvalidCycleStatusError`,
    `AlreadyPaidError`, `AlreadyClaimedError`, `PaymentWindowElapsedError`,
    `PaymentFinalityPendingError`, `ExactPaymentRequiredError`,
    `ClaimExceedsFundedLiquidityError`, `AuthorizationCycleMismatchError`).
  - Removed the dead admin API key plumbing (`RpcProxy.withAdminApiKey`,
    `ADMIN_API_KEY_HEADER`, `ADMIN_SCOPE_SUSPEND_USERS`): core authorizes
    `updateUserSuspension` by the admin role on the SIWE session, never by an
    API key.
  - `RpcProxy.health()` returns core's report for both 200 and 503 — core
    answers 503 with the same body when a dependency is down — instead of
    retrying the 503 and throwing.
  - `Permit2AllowanceRequiredError` gains `reason`, the facilitator's own
    wording; the error re-thrown when an approval turns out to be unsponsorable
    no longer carries the SDK prefix twice.
  - Removed `resolvePublicRpcUrl` and `NetworkInfo.publicRpcUrl`: the
    public-RPC fallback went in Cycle 1 and nothing read them since.
  - `ContractGateway.deposit()` is now the raw contract call. The ERC-20
    allowance precheck that raises `Erc20AllowanceRequiredError` lives in the
    deposit client, so the self-funded fallback reads the allowance once instead
    of twice; callers of the gateway directly no longer get it.

- 6b0974a: Facilitator-sponsored gasless routes (Cycle 2 of the TypeScript SDK 2.0
  series).

  - Route pins across deposits, withdrawals, and settlement: `gasless()`,
    `eip3009()`, `permit2()` (+ `sponsorApproval()`), `selfFunded()`, with
    offline `sign()`, portable `authorization(...)`, and no-gas `verify()`
    terminals; unpinned `send()` auto-routes EIP-3009 → sponsored Permit2 →
    self-funded.
  - Authorization types and digests: EIP-3009 `ReceiveWithAuthorization`,
    Permit2 `PermitTransferFrom`, EIP-2612 `Permit`, and Core4Mica's
    `RequestWithdrawal` / `CancelWithdrawal`, built from raw domain separators
    (token separators are relayed by core — signing needs no Ethereum RPC) and
    pinned against the deployed USDC and Permit2 contracts.
  - Settlement debits pin the authorization nonce to the cycle id, as
    `payNetDebitWithAuthorization` / `payNetDebitWithPermit2` require; claims
    stay signature-free.
  - The facilitator transport keeps the three-way outcome distinction
    (transport / rejected / outcome-unknown), carries `errorCode` verbatim,
    confirms every echoed field, and never falls back to self-funding on an
    unknown outcome.

## 2.0.0-alpha.0

### Major Changes

- 34eada6: TypeScript SDK 2.0: settlement cycles and the tab-free protocol.

  - `Client.new(cfg)` → `await Client.connect(cfg)`; the client is now six
    capability sub-clients (`deposit`, `withdraw`, `payment`, `settlement`,
    `account`, `tokens`) with intent-builder terminals, replacing
    `client.user` / `client.recipient`.
  - The EIP-712 request domain now includes `verifyingContract` and the claims
    collapse to a single V1 class with an optional nested
    `ValidationRequirement` — the flat V2 validation-policy claims, the local
    hash derivation, and `PaymentGuaranteeRequestClaimsV2` are gone. Digests are
    pinned by the golden vectors shared with the Rust, Python, and Solidity
    suites.
  - x402 is tab-free: `requestTab` / `TabResponse` / `extra.tabEndpoint` are
    removed, each payment mints a random 32-byte `reqId` locally, the scheme is
    strictly `4mica-credit`, `/settle` takes the envelope object (no
    `paymentHeader`), and settlement results are typed `SettlementReceipt`s
    (failures are HTTP 200 + `success: false`).
  - `PaywallConfig` loses its required `tabEndpoint`; validation gating is
    advertised via `extra.validation`.
  - `verifyGuarantee` now BLS-verifies certificates against the operator key.
  - Removed dead surface: admin API-key management, `markDefaulted`, and the
    public-RPC fallback. Transport errors are typed `RpcError`s; GETs retry on
    429/5xx, POSTs never do; connecting stays unauthenticated until the public
    parameters resolve.

### Minor Changes

- 8998b02: Contract ABI refresh and typed reverts (Cycle 3 of the TypeScript SDK 2.0
  series).

  - `core4micaAbi` / `clearingHouseAbi` are now generated from the monorepo's
    `contracts/abi/*.json` (the same forge artifacts the Python SDK vendors) by
    `scripts/refresh-abis.sh`, and a test pins them to that source. The tab-era
    entries (`remunerate`, `payTabInERC20Token`, …) are gone; every current
    function and revert error is present, so reverts decode by name.
  - New typed reverts: `AuthorizationExpiredError`,
    `AuthorizationNotYetValidError`, `AuthorizationAlreadyUsedError`,
    `EscrowScaledUnderflowError`, and the ClearingHouse family
    (`InvalidProofError`, `CycleNotFoundError`, `InvalidCycleStatusError`,
    `AlreadyPaidError`, `AlreadyClaimedError`, `PaymentWindowElapsedError`,
    `PaymentFinalityPendingError`, `ExactPaymentRequiredError`,
    `ClaimExceedsFundedLiquidityError`, `AuthorizationCycleMismatchError`).
  - Removed the dead admin API key plumbing (`RpcProxy.withAdminApiKey`,
    `ADMIN_API_KEY_HEADER`, `ADMIN_SCOPE_SUSPEND_USERS`): core authorizes
    `updateUserSuspension` by the admin role on the SIWE session, never by an
    API key.
  - `RpcProxy.health()` returns core's report for both 200 and 503 — core
    answers 503 with the same body when a dependency is down — instead of
    retrying the 503 and throwing.
  - `Permit2AllowanceRequiredError` gains `reason`, the facilitator's own
    wording; the error re-thrown when an approval turns out to be unsponsorable
    no longer carries the SDK prefix twice.
  - Removed `resolvePublicRpcUrl` and `NetworkInfo.publicRpcUrl`: the
    public-RPC fallback went in Cycle 1 and nothing read them since.
  - `ContractGateway.deposit()` is now the raw contract call. The ERC-20
    allowance precheck that raises `Erc20AllowanceRequiredError` lives in the
    deposit client, so the self-funded fallback reads the allowance once instead
    of twice; callers of the gateway directly no longer get it.

- 6b0974a: Facilitator-sponsored gasless routes (Cycle 2 of the TypeScript SDK 2.0
  series).

  - Route pins across deposits, withdrawals, and settlement: `gasless()`,
    `eip3009()`, `permit2()` (+ `sponsorApproval()`), `selfFunded()`, with
    offline `sign()`, portable `authorization(...)`, and no-gas `verify()`
    terminals; unpinned `send()` auto-routes EIP-3009 → sponsored Permit2 →
    self-funded.
  - Authorization types and digests: EIP-3009 `ReceiveWithAuthorization`,
    Permit2 `PermitTransferFrom`, EIP-2612 `Permit`, and Core4Mica's
    `RequestWithdrawal` / `CancelWithdrawal`, built from raw domain separators
    (token separators are relayed by core — signing needs no Ethereum RPC) and
    pinned against the deployed USDC and Permit2 contracts.
  - Settlement debits pin the authorization nonce to the cycle id, as
    `payNetDebitWithAuthorization` / `payNetDebitWithPermit2` require; claims
    stay signature-free.
  - The facilitator transport keeps the three-way outcome distinction
    (transport / rejected / outcome-unknown), carries `errorCode` verbatim,
    confirms every echoed field, and never falls back to self-funding on an
    unknown outcome.

## 1.3.1

### Patch Changes

- Decouple the x402 protocol version from the 4Mica-core guarantee version in
  `X402Flow`. The tab is now opened at the guarantee version that matches the
  claims being built (`hasValidationPolicy ? 2 : 1`) and sent to the tab endpoint
  under a `guaranteeVersion` field, instead of passing the x402 protocol version.
  This fixes settlements failing with "tab only accepts guarantee version 2, got
  1" when a resource advertises x402 v2 without a validation policy (v1 claims).
