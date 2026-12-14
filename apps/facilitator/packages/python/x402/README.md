# 4mica-x402

Python integration for the x402 Payment Protocol with 4mica credit flow support.

## Install

```bash
pip install 4mica-x402
```

Optional extras:
- `fastapi` (FastAPI middleware)
- `flask` (Flask middleware)
- `httpx` (async HTTP client wrapper)
- `requests` (sync HTTP client wrapper)
- `all` (everything)

## Quick Start (Server)

```python
from fastapi import FastAPI
from fourmica_x402.http import fastapi_payment_middleware_from_config

app = FastAPI()

routes = {
    "GET /premium": {
        "accepts": {
            "scheme": "4mica-credit",
            "price": "$0.01",
            "network": "eip155:84532",
            "payTo": "0xRecipient",
        }
    }
}

middleware = fastapi_payment_middleware_from_config(routes)


@app.middleware("http")
async def x402_mw(request, call_next):
    return await middleware(request, call_next)
```

A `price` such as `"$0.01"` resolves to the USDC 4mica core lists for the network
(`GET /core/tokens`), so the advertised asset is always one core accepts. To price in
another listed token or against a self-hosted core, pass your own scheme per network:

```python
from fourmica_x402.server_scheme import FourMicaEvmScheme

middleware = fastapi_payment_middleware_from_config(
    routes,
    schemes={"eip155:84532": FourMicaEvmScheme(stablecoin_symbol="USDT")},
)
```

## Networks

| Network          | CAIP-2            | Hosted facilitator                 |
| ---------------- | ----------------- | ---------------------------------- |
| Base mainnet     | `eip155:8453`     | `https://payment.4mica.io`         |
| Ethereum mainnet | `eip155:1`        | `https://payment.4mica.io`         |
| Base Sepolia     | `eip155:84532`    | `https://testnet.payment.4mica.io` |
| Ethereum Sepolia | `eip155:11155111` | `https://testnet.payment.4mica.io` |

The middleware registers the 4mica scheme for each of them and routes each network to its
own hosted facilitator (`FACILITATOR_URLS`). An app whose routes are all on one
network doesn't depend on the other networks' facilitators: an unreachable hosted
facilitator logs a warning, and x402 only fails startup when a route's own network
has no facilitator. Passing your own `FourMicaFacilitatorClient` replaces both; give
it `networks` to limit which networks it serves.

`create_default_client_scheme` connects to each supported network's core up front. A default network
whose core can't be reached is skipped with a warning and connects on first use; a
network you pass in `core_urls` must connect.

## Quick Start (Client)

```python
from x402 import x402ClientSync
from x402.http.clients import x402_requests
from fourmica_x402.client_scheme import FourMicaEvmScheme

client = x402ClientSync()
client.register("eip155:84532", FourMicaEvmScheme("0xYourPrivateKey"))

session = x402_requests(client)
resp = session.get("https://api.example.com/premium")
print(resp.status_code, resp.text)
```

x402's client spend controls are on by default: it pays only in assets the scheme
recognizes, at most `$1` a payment. `FourMicaEvmScheme` recognizes the tokens 4mica
core lists for the network (`GET /core/tokens`), so a seller's advertised USDC passes
and the `$1` cap applies to it. Raise the cap with
`client.set_spend_controls({"max_amount_per_payment": "$5"})`. The token list comes
from the core in `core_urls`, or the hosted one, not from the `extra.rpcUrl` a seller
advertises, so name a self-hosted core in `core_urls` to pay in its tokens.

To pay on a self-hosted core, name it per network:
`FourMicaEvmScheme("0xYourPrivateKey", core_urls={"eip155:84532": "http://localhost:3000"})`.
A `core_urls` entry takes precedence over the `extra.rpcUrl` a seller advertises in
its requirements, which in turn takes precedence over the hosted core.

When a payment is refused for something the payer can fix (core wants a
checkpoint, or the payment carried a stale cycle or clock), the scheme fixes it and
x402 retries once. The retry is signed under the refused payment's request id, and
core issues one guarantee per request id, so the seller can redeem only one of the two.

The key and the core are the ones you pass. `FOURMICA_*` variables describe one
core (`FOURMICA_NETWORK` or `FOURMICA_RPC_URL`, the default network when neither is
set), and only the payer for that core takes the rest of them: the contract address,
Ethereum RPC, facilitator, auth URL and bearer token. Payers for other networks take
nothing from the environment.

## Refusals

When the facilitator refuses a settlement, the seller answers `402` with the
facilitator's response, base64 JSON in the `PAYMENT-RESPONSE` header: the
reason in `errorReason`, a message in `errorMessage`, and `retryable` and
`details` under `extra`. The reasons are listed in the
[facilitator's README](../../../README.md#errors). A successful settlement
carries the guarantee receipt in `extra.receipt`.

The client scheme fixes the refusals a payer can fix and has x402 retry the
request once with a new payment: it checkpoints when core asks for one
(`invalid_4mica_credit_checkpoint_required`), relearns the active cycle and
core's clock after a cycle or timestamp refusal, and waits out a checkpoint
cutoff. Anything else, or a recovery that fails, reaches the caller as the
`402`.

## Development

```bash
python -m build
python -m pytest
```

Install dev tools:

```bash
pip install -e .[dev]
```

The end-to-end tests in `e2e/` need a local core and facilitator;
`../../e2e/stack.sh test py` brings them up and runs the tests.
