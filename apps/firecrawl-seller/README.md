# Firecrawl seller

An MCP server that resells Firecrawl through the API proxy (`apps/proxy`), paid per call over
x402 with `4mica-credit`. It holds no Firecrawl key.

Each tool is a Firecrawl endpoint of the same name, and takes the endpoint's request body as is,
limited to the fields that keep a call within its cap (no JSON or screenshot formats, proxies or
page actions).

| Tool | Cap | Firecrawl |
| --- | --- | --- |
| `scrape` | $0.01 | `POST /v2/scrape` |
| `batch_scrape` | $0.02 | `POST /v2/batch/scrape`, up to 10 URLs |
| `batch_scrape_status` | free | `GET /v2/batch/scrape/{id}` |
| `cancel_batch_scrape` | free | `DELETE /v2/batch/scrape/{id}` |
| `crawl` | $0.02 | `POST /v2/crawl`, up to 10 pages |
| `crawl_status` | free | `GET /v2/crawl/{id}` |
| `cancel_crawl` | free | `DELETE /v2/crawl/{id}` |
| `map` | $0.002 | `POST /v2/map` |
| `search` | $0.004 | `POST /v2/search`, up to 10 results |

## Flow

1. An unpaid call gets the x402 MCP challenge: an error result whose `structuredContent` is the
   `PaymentRequired`, for the tool's cap.
2. The buyer retries with the payment in `_meta["x402/payment"]`. `@x402/mcp` verifies it with the
   facilitator, the seller calls the proxy with `x-max-cost` set to the cap, and the cap is settled
   (the guarantee issued) only if the call succeeded.
3. The proxy answers with `x-proxy-cost`, what the call cost at the price of the Firecrawl plan that
   served it (0 on a free plan). The seller pays the rest of the cap back as a `4mica-credit`
   guarantee from its own wallet to the buyer. For a job (`crawl`, `batch_scrape`) this happens on the first
   status or cancel call that carries the proxy's `x-proxy-job-cost`.

The seller wallet needs 4mica collateral of its own, since each refund locks some until the
cycle commits.

## Run

Locally, with everything but Firecrawl on this machine (needs the `4mica-core` checkout beside
this repo, Docker, and Foundry):

```bash
pnpm turbo build --filter=@4mica/firecrawl-seller^...
FIRECRAWL_API_KEY=fc-... apps/firecrawl-seller/stack.sh up   # core, facilitator, Valkey, proxy, funded wallets, seller
apps/firecrawl-seller/stack.sh buyer                         # scrapes, crawls, polls until the refund
apps/firecrawl-seller/stack.sh down
```

Against your own proxy and a hosted facilitator:

```bash
pnpm turbo build --filter=@4mica/firecrawl-seller^...
cp apps/firecrawl-seller/.env.example apps/firecrawl-seller/.env   # fill in the keys
pnpm --filter @4mica/firecrawl-seller dev     # the seller, needs the proxy running
pnpm --filter @4mica/firecrawl-seller buyer   # scrapes, crawls, polls until the refund
```

`PROXY_TOKEN` is a seller token whose SHA-256 hex is in the proxy's `sellers` table. The buyer
needs 4mica collateral; see the x402 demo's README for minting test USDC and depositing it.

`pnpm --filter @4mica/firecrawl-seller test` runs the whole MCP payment flow in process, with a
fake facilitator and proxy.
