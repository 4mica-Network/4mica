# @4mica/x402

Express middleware and client integration for the x402 Payment Protocol with 4mica credit flow support. This package provides batteries-included middleware for adding 4mica payment requirements to your Express.js applications, with automatic facilitator and scheme registration.

## Installation

```bash
pnpm install @4mica/x402
```

## Quick Start (Server)

```typescript
import express from "express";
import { paymentMiddlewareFromConfig } from "@4mica/x402/server/express";

const app = express();
app.use(express.json());

// Apply the payment middleware - facilitator and scheme are automatically configured
app.use(
  paymentMiddlewareFromConfig(
    {
      "GET /premium-content": {
        accepts: {
          scheme: "4mica-credit",
          price: "$0.10",
          network: "eip155:84532", // Base Sepolia
          payTo: "0xYourAddress",
        },
        description: "Access to premium content",
      },
    }
  )
);

// Implement your protected route
app.get("/premium-content", (req, res) => {
  res.json({ message: "This is premium content behind a paywall" });
});

app.listen(3000, () => {
  console.log("Server running on http://localhost:3000");
});
```

## Quick Start (Client)

### Using with Fetch

Use with `@x402/fetch` for automatic payment handling:

```typescript
import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { FourMicaEvmScheme } from "@4mica/x402/client";
import { privateKeyToAccount } from "viem/accounts";

// Create an EVM account
const account = privateKeyToAccount("0xYourPrivateKey");

// Create the 4mica scheme client
const scheme = await FourMicaEvmScheme.create(account);

// Wrap fetch with payment handling
const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [
    {
      network: "eip155:84532", // Base Sepolia
      client: scheme,
    },
  ],
});

// Make requests - payments are handled automatically
const response = await fetchWithPayment("https://api.example.com/premium-content");
const data = await response.json();
console.log(data);
```

`@x402/fetch` only pays in assets the scheme client recognises. `FourMicaEvmScheme` recognises
whatever 4mica core lists for the network (`GET /core/tokens`), so the server's advertised USDC
passes the client's spend controls and the default `$1` per-payment cap applies to it. Pass
`spendControls` to change the cap or allow other assets.

### Using with Axios

Use with `@x402/axios` for Axios-based applications:

```typescript
import axios from "axios";
import { wrapAxiosWithPaymentFromConfig } from "@x402/axios";
import { FourMicaEvmScheme } from "@4mica/x402/client";
import { privateKeyToAccount } from "viem/accounts";

// Create an EVM account
const account = privateKeyToAccount("0xYourPrivateKey");

// Create the 4mica scheme client
const scheme = await FourMicaEvmScheme.create(account);

// Wrap axios instance with payment handling
const api = wrapAxiosWithPaymentFromConfig(axios.create(), {
  schemes: [
    {
      network: "eip155:84532", // Base Sepolia
      client: scheme,
    },
  ],
});

// Make requests - payments are handled automatically
const response = await api.get("https://api.example.com/premium-content");
const data = response.data;
console.log(data);
```

## Server Configuration

### `paymentMiddlewareFromConfig(routes, ...options)`

The recommended middleware factory for most use cases. Automatically configures the 4mica facilitator and registers the `FourMicaEvmScheme` for all supported networks.

#### Parameters

1. **`routes`** (required): Route configurations for protected endpoints

```typescript
{
  "GET /path": {
    accepts: {
      scheme: "4mica-credit",
      price: "$0.10",
      network: "eip155:84532", // Base Sepolia
      payTo: "0xRecipientAddress",
    },
    description: "What the user is paying for",
  }
}
```

2. **`facilitatorClients`** (optional): Additional facilitator client(s) for other payment schemes
3. **`schemes`** (optional): Additional scheme registrations for other networks/schemes
4. **`paywallConfig`** (optional): Configuration for the built-in paywall UI
5. **`paywall`** (optional): Custom paywall provider
6. **`syncFacilitatorOnStart`** (optional): Whether to sync with facilitator on startup (defaults to true)

#### Validation-gated payments

To gate a payment on an external validator, advertise a nested `validation`
object in `paymentRequirements.extra`. The payer signs the same requirement
into their payment, and the guarantee only becomes payable once the validator
approves it:

```typescript
const extra = {
  validation: {
    validator: 'validator-id',         // must be on core's allowlist
    subject: '0x…32-byte hash…',       // what the validator must approve
    deadline: 1700000600,              // optional; core tightens it to the cycle cutoff
    params: '0x…',                     // optional validator-specific policy bytes
  },
}
```

#### Supported Networks

| Network          | CAIP-2            | Hosted facilitator                 |
| ---------------- | ----------------- | ---------------------------------- |
| Base mainnet     | `eip155:8453`     | `https://payment.4mica.io`         |
| Ethereum mainnet | `eip155:1`        | `https://payment.4mica.io`         |
| Base Sepolia     | `eip155:84532`    | `https://testnet.payment.4mica.io` |
| Ethereum Sepolia | `eip155:11155111` | `https://testnet.payment.4mica.io` |

The middleware registers the 4mica scheme for each of them and routes each network to its own hosted
facilitator (`FACILITATOR_URLS`), so a single app can sell on mainnet and testnet at once. An app
whose routes are all on one network doesn't depend on the other network's facilitator: x402 only
fails startup when a route's own network has no facilitator it can reach. Passing your own
`FourMicaFacilitatorClient` replaces both; give it `networks` to limit which networks it serves.

A `price` such as `"$0.10"` resolves to the stablecoin 4mica core lists for the network
(`GET /core/tokens`), so the advertised `asset` is always one core accepts. Pass
`{ coreUrls: { "eip155:84532": "http://localhost:3000/" } }` to `new FourMicaEvmScheme(...)` and
register it through the `schemes` parameter to point a network at a self-hosted core.

### Advanced Server Usage

For advanced scenarios where you need additional payment schemes or custom configuration:

#### Using `paymentMiddleware` with Custom Server

```typescript
import { paymentMiddleware } from "@4mica/x402/server/express";
import { 
  x402ResourceServer,
  FourMicaFacilitatorClient,
} from "@4mica/x402/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";

// Create 4mica facilitator. With no `url` it is the hosted testnet facilitator
// (Base Sepolia and Ethereum Sepolia); pass { url: "https://payment.4mica.io" } for Base.
const fourMicaFacilitator = new FourMicaFacilitatorClient();

// Optionally add other facilitators/schemes for additional payment methods
const otherFacilitator = new HTTPFacilitatorClient({ 
  url: "https://other-facilitator.example.com" 
});

// Create resource server with facilitators and additional schemes
// The middleware will auto-register FourMicaEvmScheme
const resourceServer = new x402ResourceServer([
  fourMicaFacilitator,
  otherFacilitator,
])
  .register("eip155:8453", new ExactEvmScheme()); // Add Base mainnet with exact scheme

app.use(paymentMiddleware(routes, resourceServer, paywallConfig));
```

#### Using `paymentMiddlewareFromHTTPServer` with HTTP Hooks

```typescript
import { paymentMiddlewareFromHTTPServer } from "@4mica/x402/server/express";
import {
  x402ResourceServer,
  x402HTTPResourceServer,
  FourMicaFacilitatorClient,
} from "@4mica/x402/server";

// Create 4mica facilitator (the hosted testnet one, as above)
const fourMicaFacilitator = new FourMicaFacilitatorClient();

// The middleware will auto-register FourMicaEvmScheme
const resourceServer = new x402ResourceServer(fourMicaFacilitator);

const httpServer = new x402HTTPResourceServer(resourceServer, routes)
  .onProtectedRequest(async (context) => {
    console.log("Protected request:", context.path);
  });

app.use(paymentMiddlewareFromHTTPServer(httpServer, paywallConfig));
```

## Client Configuration

### Multi-Network Client Setup

```typescript
import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { FourMicaEvmScheme } from "@4mica/x402/client";

const baseSepoliaScheme = await FourMicaEvmScheme.create(baseSepoliaAccount);
const baseScheme = await FourMicaEvmScheme.create(baseAccount);

const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [
    {
      network: "eip155:84532", // Base Sepolia
      client: baseSepoliaScheme,
    },
    {
      network: "eip155:8453", // Base mainnet
      client: baseScheme,
    },
  ],
});
```

### Paying on a self-hosted core

`FourMicaEvmScheme.create` connects to every network above up front. A default
network whose core can't be reached is skipped with a warning, so a mainnet outage doesn't stop
testnet payments; a network you name in `networks` or `coreUrls` must connect. A payer always signs
through a core, since every payment carries the asset's active settlement cycle, which only core
knows. Pass `coreUrls` to override a network's core API URL and `networks` to limit the
connections to the ones you use. A `coreUrls` entry takes precedence over the `extra.rpcUrl` a
resource server advertises in its requirements, which in turn takes precedence over the hosted
core, so a seller can point a payer at its self-hosted core but never away from the one the payer
chose.

```typescript
const scheme = await FourMicaEvmScheme.create(account, {
  coreUrls: { "eip155:84532": "http://localhost:3000/" },
  networks: ["eip155:84532"],
});
```

### Using Builder Pattern

```typescript
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { FourMicaEvmScheme } from "@4mica/x402/client";

const scheme = await FourMicaEvmScheme.create(account);

const client = new x402Client()
  .register("eip155:84532", scheme);

const fetchWithPayment = wrapFetchWithPayment(fetch, client);
```

## Complete Example

### Server

```typescript
import express from "express";
import { paymentMiddlewareFromConfig } from "@4mica/x402/server/express";

const app = express();
app.use(express.json());

app.use(
  paymentMiddlewareFromConfig(
    {
      "GET /api/data": {
        accepts: {
          scheme: "4mica-credit",
          price: "$0.05",
          network: "eip155:84532",
          payTo: "0x742d35Cc6634C0532925a3b844Bc9e7595f0bEb",
        },
        description: "API data access",
      },
      "POST /api/compute": {
        accepts: {
          scheme: "4mica-credit",
          price: "$0.20",
          network: "eip155:84532",
          payTo: "0x742d35Cc6634C0532925a3b844Bc9e7595f0bEb",
        },
        description: "Computation service",
      },
    }
  )
);

app.get("/api/data", (req, res) => {
  res.json({ data: "Premium data content" });
});

app.post("/api/compute", (req, res) => {
  res.json({ result: "Computation complete" });
});

app.listen(3000);
```

### Client

```typescript
import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { FourMicaEvmScheme } from "@4mica/x402/client";
import { privateKeyToAccount } from "viem/accounts";

async function main() {
  const account = privateKeyToAccount(process.env.PRIVATE_KEY as `0x${string}`);
  const scheme = await FourMicaEvmScheme.create(account);

  const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
    schemes: [
      {
        network: "eip155:84532",
        client: scheme,
      },
    ],
  });

  // Fetch premium data - payment handled automatically
  const dataResponse = await fetchWithPayment("https://api.example.com/api/data");
  const data = await dataResponse.json();
  console.log("Data:", data);

  // Make computation request - payment handled automatically
  const computeResponse = await fetchWithPayment("https://api.example.com/api/compute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input: "some data" }),
  });
  const result = await computeResponse.json();
  console.log("Result:", result);
}

main();
```

## How It Works

1. **Server Setup**: The middleware automatically registers the `FourMicaEvmScheme` and injects the 4mica facilitator client, so you don't need to configure them manually.

2. **Payment Flow** (tab-free):
   - Client makes initial request to protected resource
   - Server responds with `402 Payment Required` including payment requirements
   - Client signs a payment straight from those requirements using the 4mica
     SDK, scoped to the asset's active settlement cycle (read from 4mica core)
     and carrying a random 32-byte `reqId` minted locally; there is no round
     trip to the server or the facilitator before signing
   - Client retries the request with the payment payload
   - Server verifies and settles the payment via the 4mica facilitator; core
     issues the guarantee receipt (`FourMicaSettleResponse.receipt`, the
     operator's ECDSA signature over the guarantee) for that cycle
   - Server returns the protected resource

## Refusals

When the facilitator refuses a settlement, the server answers `402` with the
facilitator's response, base64 JSON in the `PAYMENT-RESPONSE` header: the
reason in `errorReason`, a message in `errorMessage`, and `retryable` and
`details` under `extra`. The reasons are listed in the
[facilitator's README](../../../README.md#errors).

`FourMicaEvmScheme` fixes the refusals a payer can fix and has x402 retry the
request once with a new payment: it checkpoints when core asks for one
(`invalid_4mica_credit_checkpoint_required`), relearns the active cycle and
core's clock after a cycle or timestamp refusal, and waits out a checkpoint
cutoff. Anything else, or a recovery that fails, reaches the caller as the
`402`. The retry is signed under the refused payment's request id: a refused
payment can still be redeemed later, once checkpointed or once its timestamp
has passed, and core issues one guarantee per request id, so the seller can
redeem only one of the two.

## Development

```bash
pnpm test
```

The end-to-end tests in `e2e/` need a local core and facilitator;
`../../e2e/stack.sh test ts` brings them up and runs the tests.

## License

MIT
