[![npm](https://img.shields.io/npm/v/@4mica/sdk.svg)](https://www.npmjs.com/package/@4mica/sdk)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

# 4Mica TypeScript SDK

The official TypeScript SDK for interacting with the 4Mica payment network.

## Overview

4Mica is a payment network that enables cryptographically-enforced lines of credit for autonomous
payments. Payments are guaranteed off-chain and netted into **settlement cycles**: core nets each
participant's obligations per cycle into a single net-debit or net-credit committed to an on-chain
Merkle root. This SDK provides:

- **Capability sub-clients**: `deposit`, `withdraw`, `payment`, `settlement`, `account`, `tokens`
- **Gasless routes**: sign an EIP-3009, Permit2, or EIP-2612 authorization and let a configured
  facilitator submit and pay the gas — deposits, withdrawals, and cycle settlement included
- **X402 Flow Helper**: generate `X-PAYMENT` headers for 402-protected HTTP resources — tab-free,
  with a random per-payment `reqId`, scoped to the asset's active settlement cycle
- **App API** (`@4mica/sdk/app`): read the pricing, policy and FAQs you set in the dashboard for
  one API listing or agent, check a payer's rules, and record payments, using a secret key from
  that listing or agent. See [docs/app-api.md](docs/app-api.md)
- **Golden-vector parity**: EIP-712 digests, guarantee receipts, and checkpoints are pinned by the
  same fixtures the Rust and Python SDKs test against

## Runtime-neutral

`@4mica/sdk` runs on Node, Bun, Deno, and edge runtimes. HTTP uses the global `fetch`, and payment
headers are encoded without `Buffer`, so it runs on the edge.

To charge for a route, use `@4mica/x402`'s Express middleware. The SDK is the payer's side: it
signs the payment a seller's middleware verifies.

## Installation

```bash
npm install @4mica/sdk
# or
yarn add @4mica/sdk
```

Node.js 18+ is required.

## Networks

| Shorthand          | CAIP-2            | Core API URL                             | Hosted facilitator                  |
| ------------------ | ----------------- | ---------------------------------------- | ----------------------------------- |
| `base`             | `eip155:8453`     | `https://base.api.4mica.io/`             | `https://payment.4mica.io/`         |
| `ethereum`         | `eip155:1`        | `https://ethereum.api.4mica.io/`         | `https://payment.4mica.io/`         |
| `base-sepolia`     | `eip155:84532`    | `https://base.sepolia.api.4mica.io/`     | `https://testnet.payment.4mica.io/` |
| `ethereum-sepolia` | `eip155:11155111` | `https://ethereum.sepolia.api.4mica.io/` | `https://testnet.payment.4mica.io/` |

The default network is Base mainnet (`base`), so real funds. Use `.network()` or the
`FOURMICA_NETWORK` environment variable to switch networks. A network brings its hosted
facilitator unless you pass `facilitatorUrl`, or `rpcUrl` for a self-hosted core.

```ts
import { NETWORKS } from '@4mica/sdk';

console.log(NETWORKS['base'].caip2); // "eip155:8453"
console.log(NETWORKS['base'].rpcUrl); // "https://base.api.4mica.io/"
```

## Initialization and Configuration

The SDK requires a signing key and can use sensible defaults for the rest:

- `walletPrivateKey` (**required** unless `signer` is provided): private key used for signing
- `network` (optional): select a network by shorthand or CAIP-2 id. Defaults to `base`.
- `rpcUrl` (optional): override the core API URL directly (for self-hosted deployments).
- `ethereumHttpRpcUrl` (optional): Ethereum JSON-RPC endpoint; fetched from core if omitted
- `contractAddress` (optional): Treasury contract address; fetched from core if omitted
- `facilitatorUrl` (optional): facilitator that sponsors gas; without one, every operation is self-funded
- `bearerToken` (optional): static bearer token for auth (replaces SIWE)
- `authUrl` and `authRefreshMarginSecs` (optional): SIWE auth config. SIWE is on by default
  (defaults to `rpcUrl` and 60 seconds); disable it entirely with `disableAuth()`.

> Note: `ethereumHttpRpcUrl` and `contractAddress` are fetched from the core service by default.
> Connecting validates that core accepts the payment payload version this SDK signs and resolves the
> ClearingHouse, GuaranteeRegistry, and operator signer addresses core publishes; the Ethereum RPC
> is only contacted lazily, on first on-chain use.

### 1) Using ConfigBuilder

```ts
import { Client, ConfigBuilder } from '@4mica/sdk';

async function main() {
  const cfg = new ConfigBuilder()
    .network('base-sepolia') // or "base" (the default), "ethereum", "ethereum-sepolia"
    .walletPrivateKey('0x...')
    .build();

  const client = await Client.connect(cfg);
  try {
    // use client.deposit, client.payment, client.settlement, …
  } finally {
    await client.aclose();
  }
}
```

### 2) Using Environment Variables

Set environment variables (example `.env`):

```bash
FOURMICA_WALLET_PRIVATE_KEY="0x..."
FOURMICA_NETWORK="base-sepolia"           # shorthand or CAIP-2 id; base for mainnet
# A self-hosted core instead of a network:
# FOURMICA_RPC_URL="https://core.example.com/"
# Optional overrides; the network supplies all of these:
# FOURMICA_ETHEREUM_HTTP_RPC_URL="http://localhost:8545"
# FOURMICA_CONTRACT_ADDRESS="0x..."
# FOURMICA_FACILITATOR_URL="https://testnet.payment.4mica.io"
# FOURMICA_BEARER_TOKEN="Bearer <access_token>"
# FOURMICA_AUTH_URL="https://base.sepolia.api.4mica.io/"
# FOURMICA_AUTH_REFRESH_MARGIN_SECS="60"
```

The older `4MICA_*` names still work. Shells cannot `export` a name that starts with a digit, so
set those through a `.env` file or `env`:

```bash
env 4MICA_WALLET_PRIVATE_KEY="0x..." 4MICA_NETWORK="base-sepolia" node app.js
```

Then in code:

```ts
import { Client, ConfigBuilder } from '@4mica/sdk';

const cfg = new ConfigBuilder().fromEnv().build();
const client = await Client.connect(cfg);
```

### 3) Using a Custom Signer

If you want to integrate with a custom signer (hardware wallet, remote signer, etc.), provide a
`viem` `Account` implementation. It must expose `address`, `signTypedData`, and `signMessage` for
SIWE auth.

```ts
import { Client, ConfigBuilder } from '@4mica/sdk';
import { privateKeyToAccount } from 'viem/accounts';

const signer = privateKeyToAccount(process.env.PAYER_KEY as `0x${string}`);
const cfg = new ConfigBuilder().signer(signer).build();
const client = await Client.connect(cfg);
```

### SIWE Auth

SIWE auth is on by default; the first authenticated RPC call logs in automatically. Connecting and
fetching public parameters never triggers a login — those routes are public.

```ts
import { Client, ConfigBuilder } from '@4mica/sdk';

const cfg = new ConfigBuilder()
  .walletPrivateKey('0x...')
  .rpcUrl('https://base.sepolia.api.4mica.io/')
  .build();

const client = await Client.connect(cfg);
await client.login(); // optional: pre-warm the session
```

Use a static token instead (replaces SIWE), or turn credentials off entirely:

```ts
new ConfigBuilder().walletPrivateKey('0x...').bearerToken('Bearer <access_token>').build();
new ConfigBuilder().walletPrivateKey('0x...').disableAuth().build();
```

Env vars: `4MICA_BEARER_TOKEN`, `4MICA_AUTH_URL`, `4MICA_AUTH_REFRESH_MARGIN_SECS`.

## Usage

Every field on the client is an intent-builder sub-client: an entry captures what to do
(`client.deposit.of(...)`), a route pin narrows how (`.selfFunded()`), and a terminal does it
(`.send()`, `.approve()`, `.action()`).

- `client.deposit` — depositing collateral
- `client.withdraw` — requesting, cancelling and finalizing withdrawals
- `client.payment` — signing, issuing and verifying payment guarantees
- `client.settlement` — settling a clearing cycle, from either side
- `client.account` — the signer's own balances and positions
- `client.tokens` — supported-token metadata and ERC-20 approvals
- `X402Flow` — helper for 402-protected HTTP resources

### Quick tour

```ts
import { Client, ConfigBuilder } from '@4mica/sdk';

const client = await Client.connect(
  new ConfigBuilder().network('base-sepolia').walletPrivateKey('0x...').build(),
);

// Payer: deposit collateral (native ETH; pass a token address for ERC-20).
await client.deposit.of(null, 1_000_000_000_000_000n).send();

// Payer: build a payment for the asset's active settlement cycle, then sign it.
const payload = await client.payment.newPayment(
  '0xRecipient', // recipient
  1000n,         // amount
  null,          // asset (null = native)
);
const request = await client.payment.signRequest(payload);

// Recipient: redeem the signed request for the operator's receipt, then verify it.
const receipt = await client.payment.issueGuarantee(request);
const guarantee = await client.payment.verifyGuarantee(receipt);

// After the cycle clears: debtor pays, creditor claims.
await client.settlement.pay(cycleId).send();
await client.settlement.claim(cycleId).send();
```

`client.settlement.positions()` lists the cycles the signer can still settle, so `cycleId` does
not have to be known in advance: pass a position's `cycleIdText`. On a `FourMica` session,
`client.settle()` does all of it in one call, paying every open debit and claiming every open
credit, and `client.positions()` shows what it would act on.

### Gasless routes

With a `facilitatorUrl` configured, deposits, withdrawals, and settlement run gaslessly: the
signer produces an EIP-712 authorization and the facilitator submits it at its own expense. Every
route credits the authorization's signer — the choice only changes who pays gas — and the
receipt's `route` field reports which one ran.

```ts
// Auto route: EIP-3009, then Permit2 with the approval sponsored, then self-funded
// only if Permit2 still needs an approval. Other facilitator refusals are thrown.
await client.deposit.of(usdc, 1_000_000n).send();

// Pin a scheme instead of letting the auto route decide:
await client.deposit.of(usdc, 1_000_000n).gasless().send(); // no self-funded fallback
await client.deposit.of(usdc, 1_000_000n).eip3009().send();
await client.deposit.of(usdc, 1_000_000n).permit2().sponsorApproval().send();

// Sign now, submit elsewhere (another process, session, or submitter):
const auth = await client.deposit.of(usdc, 1_000_000n).eip3009().sign();
await client.deposit.of(usdc, 1_000_000n).eip3009().authorization(auth).verify();
await client.deposit.of(usdc, 1_000_000n).eip3009().authorization(auth).send();

// Withdrawals work for ETH too — the Treasury verifies the signature itself:
await client.withdraw.request(null, amount).gasless().send();
// Pay the withdrawal to another address; the signature binds the recipient:
await client.withdraw.requestTo(usdc, 1_000_000n, recipient).gasless().send();

// Settlement debits pin the authorization nonce to the cycle id:
await client.settlement.pay(cycleId).gasless().send();
await client.settlement.claim(cycleId).gasless().send(); // claims sign nothing

client.deposit.isGaslessAvailable(); // false when no facilitator is configured
```

Facilitator rejections carry their snake_case reason (such as `rate_limited`) verbatim as
`FacilitatorRejectedError.code`, with `retryable` from the facilitator's `extra` and, when it
refused after broadcasting, the `transaction` hash to check on-chain, except
`sponsorship_unavailable` (`FacilitatorNotConfiguredError`) and `permit2_allowance_required`
(`Permit2AllowanceRequiredError`); a request
that provably never arrived is a `SponsorshipTransportError`, and anything that may have been
acted on is an `OutcomeUnknownError` — do not blindly retry those. A missing one-time Permit2
approval surfaces as `Permit2AllowanceRequiredError`.

### X402 flow (HTTP 402)

The X402 helper turns `paymentRequirements` from a `402 Payment Required` response into an
`X-PAYMENT` header (and optional `/settle` call) that the facilitator will accept.

There is **no tab step**: each payment carries a random 32-byte `reqId` minted locally. The only
read before signing is the asset's active settlement cycle, which the payment is scoped to and
stamped against by core's clock.

#### What the SDK expects from `paymentRequirements`

At minimum you need:

- `scheme` (must be exactly `4mica-credit`) and `network`
- `payTo` (recipient address), `asset`, and `maxAmountRequired` (v1) or `amount` (v2)
- optionally `extra.validation` (`{ validator, subject, deadline?, params? }`) to gate the payment
  on an external validator

#### X402 Version 1

Version 1 returns payment requirements in the JSON response body:

```ts
import { Client, ConfigBuilder, X402Flow } from '@4mica/sdk';

const cfg = new ConfigBuilder().walletPrivateKey('0x...').build();
const client = await Client.connect(cfg);
const flow = X402Flow.fromClient(client);

// 1) GET the protected endpoint and parse the JSON body
const res = await fetch('https://resource-url/resource');
const body = await res.json();

// 2) Select a payment option (raw objects are parsed and validated)
const requirements = body.accepts[0];

// 3) Build the X-PAYMENT header with the SDK
const payment = await flow.signPayment(requirements);

// 4) Call the protected resource with the header
await fetch('https://resource-url/resource', {
  headers: { 'X-PAYMENT': payment.header },
});

await client.aclose();
```

#### X402 Version 2

Version 2 uses the `payment-required` header (base64-encoded) instead of a JSON response body:

```ts
import { Client, ConfigBuilder, X402Flow, X402PaymentRequired } from '@4mica/sdk';

const cfg = new ConfigBuilder().walletPrivateKey('0x...').build();
const client = await Client.connect(cfg);
const flow = X402Flow.fromClient(client);

// 1) GET the protected endpoint and extract the payment-required header
const res = await fetch('https://resource-url/resource');
const header = res.headers.get('payment-required');
if (!header) throw new Error('Missing payment-required header');

// 2) Decode and parse the challenge
const decoded = Buffer.from(header, 'base64').toString('utf8');
const paymentRequired = X402PaymentRequired.fromRaw(JSON.parse(decoded));

// 3) Select a payment option
const accepted = paymentRequired.accepts[0];

// 4) Build the PAYMENT-SIGNATURE header with the SDK
const signed = await flow.signPaymentV2(paymentRequired, accepted);

// 5) Call the protected resource with the header
await fetch('https://resource-url/resource', {
  headers: { 'PAYMENT-SIGNATURE': signed.header },
});

await client.aclose();
```

#### Settling through a facilitator

`settlePayment` POSTs `{ x402Version, paymentPayload, paymentRequirements }` to the facilitator's
`/settle` — `paymentPayload` is the envelope object (`payment.envelope`), not the base64 header.
Rejections come back as **HTTP 200 with `success: false`**, so check the receipt:

```ts
const settled = await flow.settlePayment(payment, requirements, facilitatorUrl);
if (!settled.settlement.success) {
  console.error('settlement rejected:', settled.settlement.errorReason, settled.settlement.errorMessage);
} else {
  console.log('receipt:', settled.settlement.receipt);
}
```

Notes:

- `signPayment` and `signPaymentV2` always use EIP-712 signing and error unless the scheme is
  exactly `4mica-credit`.
- `client.payment.signRequest` signs an EIP-712 `PaymentAuthorization` under the ClearingHouse
  domain.
- `settlePayment` only hits `/settle`; resource servers should still call `/verify` first when
  enforcing access.
- `settled.settlement.receipt` is the operator's `GuaranteeReceipt` when the facilitator relays
  one; check it with `client.payment.verifyGuarantee`.
- `client.payment.verifyGuarantee` checks the receipt's ECDSA signature offline against the
  operator signer core publishes in `/core/public-params`.

#### A refused payment

Some refusals are the payer's to fix. `recoverRefusedPayment(client.payment, asset, refusal)`
checkpoints when core asks for one (`invalid_4mica_credit_checkpoint_required`), relearns the
active cycle and core's clock after a cycle or timestamp refusal, and waits out a checkpoint
cutoff of up to 10 seconds. `refusal` is `{ errorReason, extra }` from the settlement response.
It returns `true` when a payment signed afterwards can go through: sign it under the refused
one's request id, `signPaymentV2(required, accepted, { reqId })`, since core issues one
guarantee per request id and the seller can then redeem only one of the two.

`FourMica#fetch` does this itself, once per request.

### API Methods Summary

Settlement is **cycle-based**: core nets each participant's obligations for a clearing cycle into a
single net-debit or net-credit committed to an on-chain Merkle root. Participants settle by fetching
their prepared clearing action (contract address, amount, and Merkle proof) from core, then calling
the `ClearingHouse`. `cycleId` is core's text cycle id (`cycle_id_text` in clearing proofs and actions, `"{asset}:{period_start}"`); core does not resolve the on-chain `bytes32` id in this path.

#### `client.deposit`

- `of(asset, amount)` — start a deposit (`null` asset = native ETH)
  - `.send()` — deposit with the signer's own transaction
  - `.selfFunded().approve()` — grant the ERC-20 allowance a self-funded deposit pulls

#### `client.withdraw`

- `request(asset, amount).send()` — start the withdrawal (grace period runs from here)
- `requestTo(asset, amount, recipient).send()` — the same, paid out to `recipient` instead of the
  signer. The recipient is recorded with the request and cannot be changed, only cancelled;
  finalization pays it whoever submits. Same routes as `request`: `.gasless()` (with `sign()`,
  `authorization(auth).verify()` / `.send()`) and `.selfFunded()`. The receipt carries `recipient`.
  Needs a Treasury that has `requestWithdrawalTo`; on an older deployment the call reverts.
- `cancel(asset).send()` / `finalize(asset).send()`

A Treasury keeps one pending request per asset. Requesting again while one is pending throws
`WithdrawalAlreadyRequestedError`: cancel or finalize the first. Deployments that predate that
check overwrite the pending request instead and restart its grace period.

With the `FourMica` session the same request is `client.withdraw("5 USDC", { to: recipient })`,
and each entry of `client.withdrawals()` carries the `recipient` its payout goes to (the wallet
itself unless the request named another address).

#### `client.payment`

- `newPayment(recipient, amount, asset?)` — a payment payload scoped to the asset's active cycle
- `signRequest(payload)` — sign the payload as the payer, returning a `PaymentRequest`
- `issueGuarantee(request)` — redeem a signed request for the operator's `GuaranteeReceipt` (recipient)
- `verifyGuarantee(receipt)` — check the operator's signature offline and decode the `Guarantee`
- `listReceived(cycleId, page?)` — one page of the guarantees issued to the signer, as a recipient, in a cycle (on-chain `bytes32` id)
- `listIssued(cycleId, page?)` — one page of the guarantees the signer issued, as a payer, in a cycle
- `checkpointActiveCycle(asset?)` / `checkpointCycle(asset, cycleId)` — sign and submit a checkpoint

#### `client.settlement`

- `pay(cycleId)` — the debtor side: `.action()`, `.selfFunded().approve()`, `.send()`
- `claim(cycleId)` — the creditor side: `.creditor(addr)`, `.action()`, `.send()`
  (claims take no signature: the payout goes to the address the committed leaf names)

#### `client.account`

- `assets()` — the signer's position in every asset
- `principalBalance(asset?)` / `withdrawableBalance(asset?)` / `stablecoinPosition(token)` (pool
  shares: `userShares`, `totalUserShares`, `protocolShares`, `poolShares`, `poolAssets`, `strategy`)
- `assetBalance(asset?)` — the balance guarantees are accounted against (may lag the chain)

#### `client.tokens`

- `supported()` — depositable assets and their metadata
- `approve(token, amount)` — ERC-20 allowance for the Treasury contract

### Validated guarantees

A payer can agree that a guarantee only becomes payable once an external validator approves it, by
attaching a `ValidationRequirement` to the payload before signing (or letting `X402Flow` read it
from `extra.validation`). The requirement is bound into the salted recipient commitment the payer
signs:

```ts
import { ValidationRequirement } from '@4mica/sdk';

const payload = (await client.payment.newPayment(recipient, amount, asset)).withValidation(
  new ValidationRequirement({
    validator: 'validator-id',        // must be on core's allowlist
    subject: '0x…32-byte hash…',      // what the validator must approve
    deadline: 1700000600,             // optional; core tightens it to the cycle cutoff
    params: '0x…',                    // optional validator-specific policy bytes
  }),
);
const request = await client.payment.signRequest(payload);
```

### Checkpoints

A checkpoint is the payer's signed running total of its payments in a cycle. Core caps how many
guarantees a payer may hold past its latest checkpoint; past the cap, issuance is refused with
`CheckpointRequiredError`. Only the payer can sign its checkpoint, so run these on the payer's
client — for the active cycle, or for the cycle a refusal names:

```ts
import { CheckpointRequiredError } from '@4mica/sdk';

await client.payment.checkpointActiveCycle(asset); // undefined when there is nothing to cover

try {
  await client.payment.issueGuarantee(request);
} catch (err) {
  if (err instanceof CheckpointRequiredError) {
    await client.payment.checkpointCycle(err.details.assetAddress, err.details.cycleId);
    // then retry the issuance
  }
}
```

Both methods retry once when core answers `CheckpointMismatchError` (the batch moved while it was
being signed). Core's batch is checked before it is signed — every payment must be one the payer
signed, in this cycle and asset, past the previous checkpoint, and counted once — and a batch that
fails those checks throws `UntrustedCheckpointBatchError` instead of being signed. `cycleId` here
is the on-chain `bytes32` id, not the text id settlement takes.

## Error Handling

All SDK errors extend `FourMicaError`, in per-area families mirroring the Rust SDK:

```ts
import {
  ConfigError,                 // invalid ConfigBuilder input
  RpcError,                    // 4Mica core service error (has .status, .body, .code, .details)
  CoreRefusalError,            //   ├ core's coded refusals (an RpcError): CheckpointRequiredError,
                               //   │ CheckpointMismatchError, CycleMismatchError, …
  ClientError,                 //   ├ ClientInitializationError, ChainRpcUnavailableError, …
  PaymentError,                //   ├ SigningError, AddressMismatchError, MalformedReceiptError,
                               //   │ ReceiptSignerMismatchError, UntrustedCheckpointBatchError, …
  ContractError,               //   ├ typed on-chain reverts: AmountZeroError,
                               //   │ InsufficientLiquidityError, PausedError, …, UnknownRevertError
  Erc20AllowanceRequiredError, // a self-funded token pull needs an allowance first
  X402Error,                   // x402 flow error (bad scheme, settlement transport)
  AuthError,                   // base class for all auth errors
} from '@4mica/sdk';

try {
  await client.settlement.pay(cycleId).send();
} catch (err) {
  if (err instanceof Erc20AllowanceRequiredError) {
    await client.settlement.pay(cycleId).selfFunded().approve();
  }
}
```

## License

MIT
