# @4mica/mpp

4Mica clearing as a payment method for the [Machine Payments Protocol](https://mpp.dev), built on [`mppx`](https://www.npmjs.com/package/mppx).

The method is named `clearing` and supports the `charge` intent. A buyer pays by signing a 4Mica payment authorization against their collateral; the seller's facilitator turns it into a guarantee, and the seller serves the request. Nothing moves on-chain per request: the guarantee is the payment, and it settles when the cycle closes.

## Installation

```bash
pnpm install @4mica/mpp mppx
```

`mppx` needs `viem` 2.57.19 or newer.

## Seller

`clearing.charge` resolves the asset and the facilitator once, then returns a method you hand to `mppx`.

```ts
import { clearing } from "@4mica/mpp/server";
import { Mppx } from "mppx/server";

const mppx = Mppx.create({
  methods: [
    await clearing.charge({
      network: "base",
      recipient: "0xYourAddress",
    }),
  ],
  realm: "api.example.com",
  secretKey: process.env.MPP_SECRET_KEY,
});

export async function handler(request: Request): Promise<Response> {
  const result = await mppx.charge({ amount: "0.01" })(request);
  if (result.status === 402) return result.challenge;
  return result.withReceipt(Response.json({ data: "paid content" }));
}
```

| Option           | Default                          | Description                                                                 |
| ---------------- | -------------------------------- | --------------------------------------------------------------------------- |
| `network`        | —                                | Network shorthand (`base`, `base-sepolia`, …) or a CAIP-2 id (`eip155:8453`). |
| `recipient`      | —                                | Address the guarantees are issued to.                                       |
| `asset`          | `"USDC"`                         | A symbol core knows on that network, or `{ address, decimals }`.            |
| `facilitatorUrl` | The network's hosted facilitator | Facilitator that verifies and settles.                                      |
| `coreUrl`        | The network's hosted core        | Core API used to resolve an asset symbol. Not needed with `{ address, decimals }`. |
| `fetch`          | The global `fetch`               | `fetch` used for the facilitator and core calls.                            |

`amount` in `mppx.charge` is a decimal amount of the asset (`"0.01"` is one cent of USDC). `chainId`, `currency`, `decimals` and `recipient` come from the configuration and can be overridden per call.

### MCP tools

```ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Mppx, Transport } from "mppx/server";

const mppx = Mppx.create({
  methods: [await clearing.charge({ network: "base", recipient: "0xYourAddress" })],
  realm: "mcp.example.com",
  secretKey: process.env.MPP_SECRET_KEY,
  transport: Transport.mcpSdk(),
});

const server = new McpServer({ name: "seller", version: "1.0.0" });
server.registerTool("scrape", { description: "A paid tool" }, async (extra) => {
  const result = await mppx.charge({ amount: "0.01" })(extra);
  if (result.status === 402) throw result.challenge;
  return result.withReceipt({ content: [{ type: "text", text: "scraped" }] });
});
```

`McpServer` passes the `-32042` payment-required error through as a JSON-RPC error, but turns a `-32043` verification failure into a tool result with `isError: true` and only the message text. The refusal code is therefore part of the message (`Payment verification failed: invalid_4mica_credit_…: …`), and `@4mica/sdk` reads it from there.

## Buyer

`@4mica/sdk` speaks MPP on its own. `client.fetch` and `client.callTool` answer a `clearing` challenge the same way they answer an x402 one, under the same spend limits:

```ts
import { FourMica } from "@4mica/sdk";

await using client = await FourMica.connect({
  privateKey: process.env.PRIVATE_KEY,
  network: "base",
  spend: { perPayment: "0.10 USDC" },
});

const response = await client.fetch("https://api.example.com/paid");
```

To pay from an `mppx` client next to other methods, pass the clearing method a low-level 4Mica client:

```ts
import { clearing } from "@4mica/mpp/client";
import { Mppx } from "mppx/client";

const mppx = Mppx.create({
  methods: [clearing.charge({ client: await client.lowLevel() })],
  polyfill: false,
});

const response = await mppx.fetch("https://api.example.com/paid");
```

The `mppx` client signs and sends one credential. Recovery from a refusal the payer can fix (a checkpoint that is due, a cycle that rolled over) is in `@4mica/sdk`'s `client.fetch`, not here.

## Wire format

### Challenge request

The `request` parameter of the `Payment` challenge, for `method="clearing"`, `intent="charge"`:

```json
{
  "amount": "10000",
  "currency": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  "recipient": "0xYourAddress",
  "methodDetails": { "chainId": 8453 }
}
```

| Field                      | Description                                                    |
| -------------------------- | -------------------------------------------------------------- |
| `amount`                   | Amount in the asset's base units, as a decimal string.         |
| `currency`                 | Asset contract address. The zero address is the native asset. |
| `recipient`                | Address the guarantee is issued to.                            |
| `methodDetails.chainId`    | EVM chain id of the 4Mica deployment.                          |
| `methodDetails.validation` | Optional validation policy the payment must carry.             |
| `description`, `externalId` | Optional, as in the MPP `charge` intent.                      |

### Credential payload

```json
{
  "payment": {
    "version": "v1",
    "user_address": "0x…",
    "recipient_address": "0x…",
    "cycle_id": "0x…",
    "req_id": "0x…",
    "amount": "0x…",
    "asset_address": "0x…",
    "timestamp": 1767225600,
    "salt": "0x…"
  },
  "signature": "0x…"
}
```

`payment` is the 4Mica payment authorization in the form core takes it, and `signature` is the payer's EIP-712 signature over it. `source` is `did:pkh:eip155:<chainId>:<payer>`.

### Binding to the challenge

A 4Mica authorization does not carry the challenge, so the payer derives the request id from it. It is the challenge hash `mppx` defines for its `evm` method (`challengeHash` in `mppx/evm`), read as a `uint256`:

```
reqId = uint256(keccak256(utf8(JSON.stringify([id, realm]))))
```

The seller recomputes it and rejects a credential whose `req_id` differs, so an authorization signed for one challenge cannot be presented against another. Core accepts a request id once per payer, asset and cycle, which makes a replayed credential a no-op.

Test vector: id `challenge-1`, realm `api.example.com` gives `0xa5a982572952d7afac92f900d4243d188d2d75b98af08a99a5c3a177074a4134`.

### Receipt

```json
{
  "method": "clearing",
  "reference": "<cycleId>:0x<reqId as 64 hex digits>",
  "status": "success",
  "timestamp": "2026-01-01T00:00:00.000Z",
  "guarantee": { "receipt": { }, "signature": "0x…" }
}
```

`status: "success"` means the facilitator issued a guarantee for the payment. `guarantee` is core's signed receipt; a buyer can check it with `client.payment.verifyGuarantee` from `@4mica/sdk`.

### Refusals

A refused payment is a `402` with an `application/problem+json` body of type `https://paymentauth.org/problems/verification-failed` and the same challenge. The facilitator's answer is in `details`:

```json
{
  "type": "https://paymentauth.org/problems/verification-failed",
  "status": 402,
  "detail": "Payment verification failed: invalid_4mica_credit_checkpoint_required: ….",
  "details": {
    "errorReason": "invalid_4mica_credit_checkpoint_required",
    "errorMessage": "…",
    "extra": { "retryable": true, "details": { } }
  }
}
```

`errorReason` and `extra` are the facilitator's `/settle` fields, unchanged from the x402 `4mica-credit` scheme. A payer that fixes the cause answers the same challenge again, so the request id does not change.

## Tests

```bash
pnpm --filter @4mica/mpp test
apps/facilitator/packages/e2e/stack.sh test mpp
```

The first runs a real `mppx` server over HTTP and over MCP against a stand-in facilitator. The second runs `e2e/` against the local core and facilitator.
