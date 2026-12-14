# @4mica/x402

## 2.4.0

### Minor Changes

- 330091c: Ethereum mainnet (`eip155:1`) joins Base Sepolia, Ethereum Sepolia and Base mainnet as a supported network. `SUPPORTED_NETWORKS` now lists it, so `paymentMiddlewareFromConfig` registers the 4mica scheme for it and `FourMicaEvmScheme.create` connects to its core up front, and `FACILITATOR_URLS` routes it to the mainnet facilitator, `https://payment.4mica.io`.

  The Python package `4mica-x402` gets the same change to `SUPPORTED_NETWORKS` and `FACILITATOR_URLS` in 2.3.0.

- a6c1b73: The server scheme supports the `upfront` payment flow next to `authorization`,
  which stays the default. A resource server that sets
  `extra.paymentFlow: 'upfront'` has the guarantee issued before its handler
  runs, so a payer without the collateral is refused before the seller does any
  work. A handler that then fails is the seller's to refund.

### Patch Changes

- Updated dependencies [330091c]
- Updated dependencies [51cdf7b]
  - @4mica/sdk@2.4.0

## 2.3.0

### Minor Changes

- ff231a7: The client `FourMicaEvmScheme` has `recover(requirements, refusal)`, which fixes what a refused settlement says is stale, for payments settled outside an x402 request, such as a seller's refunds.

### Patch Changes

- ff231a7: `FourMicaEvmScheme` recovers refused payments with `recoverRefusedPayment`
  from `@4mica/sdk`, where it moved. Its behaviour is unchanged.
- Built on `@x402/core` and `@x402/express` 2.33.0 (was 2.28.0), which use a
  zod release patched for GHSA-mrhx-c7xc-m3w5. The peer ranges follow theirs:
  `express` is now `^4.22.3 || ^5.3.0` and, if you install it, `@x402/paywall`
  is `^2.33.0`.
- Updated dependencies [ff231a7]
  - @4mica/sdk@2.2.0

## 2.2.0

### Minor Changes

- e6a3302: Ethereum Sepolia (`eip155:11155111`) joins Base Sepolia and Base mainnet as a
  supported network. `SUPPORTED_NETWORKS` now lists it, so
  `paymentMiddlewareFromConfig` registers the 4mica scheme for it and
  `FourMicaEvmScheme.create` connects to its core up front, and
  `FACILITATOR_URLS` routes it to the testnet facilitator,
  `https://testnet.payment.4mica.io`.

  The Python package `4mica-x402` gets the same change to `SUPPORTED_NETWORKS`
  and `FACILITATOR_URLS`.

- a539a28: The server scheme parses `Money` prices exactly and refuses to guess.

  - A price with more decimal places than the token has is now an error
    (`AmountPrecisionError`) instead of being silently truncated: `"$0.0000015"`
    on 6-decimal USDC used to become 1 base unit and now throws. Round the price
    yourself.
  - Prices are parsed as exact decimals, with no float rounding. A small price no
    longer turns into a garbage amount (`"$0.0000001"` used to produce
    `"1e-7000000"`); a number price such as `1e-7` is read as `0.0000001`.
  - A malformed price is an error instead of being read up to the first bad
    character: `"1.5abc"`, `"$1,000.00"`, `"-1"`, `"1e-7"` and `".5"` all throw.
    Only an optional leading `$` and surrounding whitespace are stripped.
  - Two tokens in core's list reporting the stablecoin symbol is now an error
    (`AmbiguousTokenError`) instead of the first one being advertised. A symbol
    core does not list throws `TokenNotSupportedError`, naming what it does
    accept.

### Patch Changes

- fac2a02: Two fixes to `FourMicaEvmScheme`, both bringing it in line with the Python
  package `4mica-x402`:

  - After fixing a refused payment, the scheme signs the retry under the refused
    payment's request id instead of a fresh one. A refused payment can still be
    redeemed later, once checkpointed or once its timestamp has passed, and core
    issues one guarantee per request id, so a seller could previously settle both
    the refused payment and its retry. It now gets one or the other. The id is
    kept for that one request, so concurrent payments at the same price never
    take each other's, and it stays until the retry is signed. A refused payment
    whose request id is missing or not a uint256 is neither recovered nor
    retried.
  - The payer's own `coreUrls` entry now takes precedence over the `extra.rpcUrl`
    a seller advertises, which still takes precedence over the hosted core. A
    seller could previously point a payer configured for one core at another of
    its choosing.

  The facilitator also has a new refusal, `invalid_4mica_credit_recipient_suspended`,
  for a payment whose recipient core has suspended. It used to be reported as
  `invalid_4mica_credit_payer_suspended`. The scheme does not try to recover from
  either.

- Updated dependencies [6e02c2d]
- Updated dependencies [d401de7]
- Updated dependencies [e6a3302]
- Updated dependencies [e6a3302]
- Updated dependencies [f13fffc]
- Updated dependencies [6e02c2d]
- Updated dependencies [fac2a02]
- Updated dependencies [e6a3302]
- Updated dependencies [6e02c2d]
- Updated dependencies [c60bf35]
- Updated dependencies [fac2a02]
  - @4mica/sdk@2.1.0

## 2.1.0

### Minor Changes

- 551626d: Base mainnet (`eip155:8453`) joins Base Sepolia as a supported network.

  - `SUPPORTED_NETWORKS` is now `['eip155:84532', 'eip155:8453']`, so `paymentMiddlewareFromConfig`
    registers the 4mica scheme for Base mainnet and `FourMicaEvmScheme.create` connects to it.
  - The middleware routes each network to its own hosted facilitator: Base Sepolia to
    `https://testnet.payment.4mica.io`, Base mainnet to `https://payment.4mica.io`. The map is
    exported as `FACILITATOR_URLS`, and `hostedFacilitatorClients(networks)` builds the clients.
  - `FourMicaFacilitatorClient` takes an optional `networks` list and narrows its `/supported` to
    it, so two facilitators can sit side by side without either claiming the other's network.
  - `FourMicaEvmScheme.create` no longer fails when a default network's core is unreachable: it
    warns and skips that network. A network named in `networks` or `coreUrls` still has to connect.

  The Python package `4mica-x402` gets the same changes in 2.1.0: `SUPPORTED_NETWORKS`,
  `FACILITATOR_URLS`, `hosted_facilitator_clients` / `hosted_facilitator_clients_sync`, a `networks`
  argument on both facilitator clients, and a `create_default_client_scheme` that skips an
  unreachable default core.

## 2.0.0

### Major Changes

- bcc328f: Base Sepolia is the only default network for now, since it is the one running
  the 2.0 protocol. `FourMicaEvmScheme.create` connects only to it up front (other
  networks still connect lazily on a first payment), and the Express middleware
  registers the 4mica scheme only for it, so a seller on another network registers
  the scheme explicitly. Before, `create` also connected to Base mainnet and
  Ethereum Sepolia and failed when either was unreachable.
- bcc328f: Built on `@4mica/sdk`'s checkpointed guarantees (core 2.0.0-alpha.4).

  - Client: every payment carries the asset's active settlement cycle, which only
    core knows, so `FourMicaEvmScheme` always signs through a core: the seller's
    `extra.rpcUrl`, then `coreUrls`, then the hosted deployment. The path that
    signed locally from an EIP-712 domain in `extra` is removed. The x402
    `payload` is now `{ payload: { version: "v1", ... }, signature }`.
  - Server: requirements no longer carry `extra.name`, `extra.version` and
    `extra.verifyingContract`; a payer reads core's ClearingHouse domain from the
    core it signs against. `enhancePaymentRequirements` returns the requirements
    unchanged and makes no call to core. The `FourMicaDomainExtra` type is gone.
  - The settle response's BLS certificate is replaced by core's guarantee
    receipt: `FourMicaSettleResponse.certificate` (`CertificateResponse`,
    `{ claims, signature }`) becomes `receipt` (`GuaranteeReceiptResponse`,
    `{ receipt, signature }`), lifted from the facilitator's `extra.receipt`.
    Verify it with `@4mica/sdk`'s `client.payment.verifyGuarantee`.
  - `FourMicaFacilitatorClient.settle` delegates to `@x402/core`'s client, which
    parses the facilitator's x402-shaped response as is, and returns a refusal
    with `success: false` instead of throwing. The `txHash`, `networkId` and
    `error` aliases on `FourMicaSettleResponse` are gone; read `transaction`,
    `network` and `errorReason`.

- bcc328f: Facilitator refusals reach the payer, and the client recovers from the ones it
  can fix.

  - Express: the middlewares wrap `@x402/express` instead of a copy of it. A
    refused settlement now answers `402` with the facilitator's response in
    `PAYMENT-RESPONSE` (`errorReason`, `errorMessage`, `extra.retryable`,
    `extra.details`) rather than a `{ error, details }` body, and routes are
    matched on the decoded path as well, so an encoded path separator no longer
    skips payment. `ExpressAdapter` and `setSettlementOverrides` are re-exported
    from `@x402/express`.
  - Client: `FourMicaEvmScheme` checkpoints when core asks for one, relearns the
    active cycle and core's clock after a cycle or timestamp refusal, and waits
    out a checkpoint cutoff, then has x402 retry the request once.
  - Built on `@x402/core` and `@x402/express` 2.28.

- 70d83f9: First release on `@4mica/sdk` 2.0 and the tab-free protocol.

  - The tab handshake is gone: clients sign their claim straight from the payment
    requirements with a random 32-byte `reqId`. `FourMicaFacilitatorClient.openTab`,
    the `OpenTab*` types, the Express middlewares' `tabConfig` parameter and the
    server scheme's `advertisedTabEndpoint` are removed. The flat ERC-8004 policy
    types are replaced by `FourMicaRequirementsExtra` with a nested `validation`.
  - Server: a `Money` price (`"$0.10"`) resolves to the stablecoin 4mica core lists
    for the network (`GET /core/tokens`) instead of a hardcoded USDC table, so the
    advertised `asset` is always one core accepts. `new FourMicaEvmScheme({
coreUrls?, stablecoinSymbol? })` points a network at a self-hosted core or
    picks another listed token. The EIP-3009 `name` / `version` hints in `extra`
    are gone: a 4mica-credit payer signs against core's guarantee domain.
  - Client: `FourMicaEvmScheme.create(account, { coreUrls?, networks? })`
    overrides a network's core and limits the up-front connections. The scheme
    implements `findDefaultAsset` from core's token list, so `@x402/fetch` spend
    controls accept the advertised asset and apply their USD cap to it.
  - Express: the middlewares no longer overwrite a scheme server the caller
    registered for a hosted network, so a self-hosted core on a hosted chain id
    works.
  - Supported networks: Base (`eip155:8453`) and Base Sepolia (`eip155:84532`)
    for x402 v1 and v2; Ethereum Sepolia for v1 only.

### Minor Changes

- 9136814: The server scheme advertises core's EIP-712 domain on every requirement, as
  `extra.name`, `extra.version` and `extra.verifyingContract` (`eip712_name`,
  `eip712_version` and `contract_address` from `GET /core/public-params`, fetched
  once per network). The client signs from those fields when they are present
  instead of connecting to core, taking the chain id from `network`, so a payer
  needs no core URL for a seller that advertises them. Requirements without them
  are signed as before.

### Patch Changes

- Updated dependencies [bcc328f]
- Updated dependencies [bcc328f]
- Updated dependencies [34eada6]
- Updated dependencies [8998b02]
- Updated dependencies [6b0974a]
  - @4mica/sdk@2.0.0

## 2.0.0-alpha.2

### Major Changes

- 70d83f9: First release on `@4mica/sdk` 2.0 and the tab-free protocol.

  - The tab handshake is gone: clients sign their claim straight from the payment
    requirements with a random 32-byte `reqId`. `FourMicaFacilitatorClient.openTab`,
    the `OpenTab*` types, the Express middlewares' `tabConfig` parameter and the
    server scheme's `advertisedTabEndpoint` are removed. The flat ERC-8004 policy
    types are replaced by `FourMicaRequirementsExtra` with a nested `validation`.
  - Server: a `Money` price (`"$0.10"`) resolves to the stablecoin 4mica core lists
    for the network (`GET /core/tokens`) instead of a hardcoded USDC table, so the
    advertised `asset` is always one core accepts. `new FourMicaEvmScheme({
coreUrls?, stablecoinSymbol? })` points a network at a self-hosted core or
    picks another listed token. The EIP-3009 `name` / `version` hints in `extra`
    are gone: a 4mica-credit payer signs against core's guarantee domain.
  - Client: `FourMicaEvmScheme.create(account, { coreUrls?, networks? })`
    overrides a network's core and limits the up-front connections. The scheme
    implements `findDefaultAsset` from core's token list, so `@x402/fetch` spend
    controls accept the advertised asset and apply their USD cap to it.
  - Express: the middlewares no longer overwrite a scheme server the caller
    registered for a hosted network, so a self-hosted core on a hosted chain id
    works.
  - Supported networks: Base (`eip155:8453`) and Base Sepolia (`eip155:84532`)
    for x402 v1 and v2; Ethereum Sepolia for v1 only.

### Minor Changes

- 9136814: The server scheme advertises core's EIP-712 domain on every requirement, as
  `extra.name`, `extra.version` and `extra.verifyingContract` (`eip712_name`,
  `eip712_version` and `contract_address` from `GET /core/public-params`, fetched
  once per network). The client signs from those fields when they are present
  instead of connecting to core, taking the chain id from `network`, so a payer
  needs no core URL for a seller that advertises them. Requirements without them
  are signed as before.

### Patch Changes

- Updated dependencies [34eada6]
- Updated dependencies [8998b02]
- Updated dependencies [6b0974a]
  - @4mica/sdk@2.0.0-alpha.0

## 2.0.0-alpha.1

- Breaking: migrate to `@4mica/sdk` 2.0 and the tab-free protocol. The tab
  handshake is gone — clients sign their claim straight from the payment
  requirements with a random 32-byte `reqId`.
- Breaking: `FourMicaEvmScheme` (server) takes no `advertisedTabEndpoint`;
  `enhancePaymentRequirements` no longer injects `extra.tabEndpoint`.
- Breaking: the Express middlewares lose their `tabConfig` parameter and the
  tab-open route interception.
- Breaking: `FourMicaFacilitatorClient.openTab`, `OpenTabRequest`,
  `OpenTabResponse`, and `OpenTabError` are removed (`POST /tabs` no longer
  exists).
- Breaking: `FourMicaV2RequirementsExtra` / `FourMicaPaymentRequirementsV2`
  (the flat ERC-8004 validation policy) are replaced by
  `FourMicaRequirementsExtra` with a nested `validation`
  (`{ validator, subject, deadline?, params? }`).

## 0.3.0

- Breaking: include `reqId` in `PaymentGuaranteeRequestClaims` and signing payloads (EIP-712/EIP-191).
- Breaking: X402 envelopes now emit `req_id` and `TabResponse` exposes `nextReqId` for claim building.
- Fix: `listRecipientTabs` query parameter uses `settlement_status` to match core API.
- Improve: RPC admin endpoints return typed `UserSuspensionStatus`/`AdminApiKey*` models and errors carry status metadata.
- Fix: contract gateway disambiguates overloaded withdrawal functions for ethers v6.
