# @4mica/mpp-demo

A testnet seller that speaks the Machine Payments Protocol and is paid in 4Mica credit, together with the page an agent follows to pay it. It is what the one-line prompt points at:

```text
Pay an MPP seller with 4Mica credit on testnet: follow https://<host>/try.md
```

It does three things:

- `GET /try.md` serves the instructions, with this service's own URL and the CLI command filled in.
- `POST /fund` mints test tokens to a new wallet, so an agent with no funds can deposit collateral.
- `GET /paid` is a stock `mppx` route charged with `clearing.charge` from `@4mica/mpp/server`.

## Routes

| Route | Answer |
| --- | --- |
| `GET /health` | `200 {"status":"ok"}` |
| `GET /` | Two lines of text pointing at `/try.md`. |
| `GET /try.md` | The instructions, as `text/markdown`. |
| `POST /fund` | Body `{"address":"0x…"}`. Mints `FUND_AMOUNT` to the address and waits for the transaction. `200 {address, amount, asset, transaction}`. |
| `GET /paid` | `402` with a `Payment` challenge (`method="clearing"`, `intent="charge"`), or `200 {paid, method, servedAt}` with a `Payment-Receipt` once paid. |

`POST /fund` grants each address once. A repeat answers `200` with `alreadyFunded: true` and the first transaction, and mints nothing. It answers `400` for a body without a valid address, `429` with `Retry-After` when the caller's network address or the whole service is over its limit, and `502` when the mint fails. Mints run one at a time, so two requests never share the sender's nonce. Grants and limits are kept in memory and start over when the service restarts.

`GET /paid` answers `503` while the asset cannot be resolved from core, and tries again on the next request.

## Configuration

Everything comes from the environment. A missing or malformed value stops the service at startup with an error that names the variable.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4020` | Port to listen on. |
| `PUBLIC_URL` | `http://localhost:<PORT>` | The URL agents reach the service at. Used in the page and to build request URLs. |
| `NETWORK` | `base-sepolia` | Network shorthand or CAIP-2 id. |
| `CORE_URL` | The network's hosted core | Core API. Required for a network 4Mica does not host. |
| `FACILITATOR_URL` | The network's hosted facilitator | Facilitator that verifies and settles. Required for a network 4Mica does not host. |
| `ASSET` | `USDC` | Symbol of a token core lists on the network. Not the native asset: the service has to mint it. |
| `PRICE` | `0.001` | Price of one request, in units of the asset. |
| `PAY_TO` | required | Address the guarantees are issued to. |
| `MPP_SECRET_KEY` | required | Secret `mppx` signs challenge ids with, at least 32 characters. |
| `REALM` | Host of `PUBLIC_URL` | Realm of the challenges. |
| `FUND_RPC_URL` | required | JSON-RPC URL of the chain the tokens are minted on. |
| `FUND_KEY` | required | Private key that sends the mint. It needs the chain's native token for gas. |
| `FUND_AMOUNT` | `1` | Tokens minted per grant, and the amount the page tells the agent to deposit. |
| `FUND_FAUCET` | unset | Faucet contract. Set: calls `mint(address token, address to, uint256 amount)` on it, the Aave testnet faucet. Unset: calls `mint(address to, uint256 amount)` on the token itself, which the local stack's mock tokens allow. |
| `FUND_PER_IP` | `5` | Grants one network address may take in an hour. |
| `FUND_DAILY_CAP` | `500` | Grants the service makes in a UTC day. |
| `TRUST_PROXY_HOPS` | `0` | How many reverse proxies in front of the service append to `X-Forwarded-For`. See [Behind a proxy](#behind-a-proxy). |
| `CLI_COMMAND` | `npx -y @4mica/cli` | How the page tells the agent to run the 4Mica CLI. |
| `NETWORK_LABEL` | `NETWORK` | How the page names the network to the agent. |
| `CLI_NETWORK` | unset | When set, the page adds `--network <value>` to the deposit, fetch and balance commands. |
| `PAID_CALLS` | `5` | How many paid requests the page asks for. |

On Base Sepolia the faucet is `0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc`; `docs/getting-started/test-tokens.mdx` has the others.

## Run

Against the hosted Base Sepolia testnet:

```bash
PAY_TO=0xYourAddress \
MPP_SECRET_KEY=$(openssl rand -hex 32) \
FUND_RPC_URL=https://sepolia.base.org \
FUND_KEY=0xKeyWithTestnetEth \
FUND_FAUCET=0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc \
PUBLIC_URL=https://mpp-demo.example.com \
pnpm --filter @4mica/mpp-demo start
```

Against a local stack (core on 3000, the facilitator on 8080, anvil on 8545), point it at them and let the page use a locally built CLI:

```bash
NETWORK=eip155:84532 \
CORE_URL=http://127.0.0.1:3000 \
FACILITATOR_URL=http://127.0.0.1:8080 \
PAY_TO=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC \
MPP_SECRET_KEY=local-demo-secret-key-that-is-long-enough-0123 \
FUND_RPC_URL=http://127.0.0.1:8545 \
FUND_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
CLI_COMMAND=/path/to/a/local/4mica \
pnpm --filter @4mica/mpp-demo start
```

`@4mica/mpp` and `@4mica/sdk` are consumed as built packages, so build them first: `pnpm turbo run build --filter=@4mica/mpp`.

`pnpm --filter @4mica/mpp-demo build` then `serve` runs the bundled file the container runs, instead of the TypeScript source.

## Behind a proxy

`FUND_PER_IP` is keyed by the caller's network address. With `TRUST_PROXY_HOPS=0` that is the address of the connection, and `X-Forwarded-For` is ignored, because a caller can put anything in it.

Behind a reverse proxy every connection comes from the proxy, so set `TRUST_PROXY_HOPS` to the number of proxies that append to `X-Forwarded-For`. The service then counts that many entries back from the end of the header: with one proxy, the last entry, which is the address the proxy itself saw. Entries further left are the caller's own and are never used. A request whose header is missing or shorter than the hop count is keyed by the connection address.

Set it to exactly the number of proxies. Too high, and a caller chooses its own key and the limit stops nothing; too low, and all callers share the proxy's address.

## Deploy

`pnpm --filter @4mica/mpp-demo build` bundles the service and its dependencies into the single file `dist/main.js`. That file is all a host needs: copy it as `main.mjs` to any machine with Node.js 22 or later and run `node main.mjs` with the variables above. It listens on `PORT` on every interface, so put it behind a reverse proxy that terminates TLS, and set `TRUST_PROXY_HOPS` to match.

The proxy has to allow about two minutes for an answer, because `POST /fund` waits for its mint to be mined.

`FUND_KEY` pays the gas of every mint. On Base Sepolia one mint used 87,902 gas and cost about 0.0000005 ETH in December 2026, so 0.001 testnet ETH covers roughly 1,900 grants at that gas price. When it runs out, `POST /fund` answers `502 mint_failed`; nothing else stops working.

Do not change `MPP_SECRET_KEY` or `PUBLIC_URL` casually. The secret signs challenge ids, so a challenge issued before a change is refused after it, and the host of `PUBLIC_URL` is the realm that payers sign over.

## Test

```bash
pnpm --filter @4mica/mpp-demo test
```

The tests call the request handler in process: no socket, no chain. The facilitator and core are a stand-in `fetch`, the funder is a fake, and the buyer is the real `@4mica/sdk` paying over MPP. A run against a real core, facilitator and chain needs the local stack.
