# Firecrawl seller

An MCP server that resells Firecrawl through the API proxy (`apps/proxy`), paid per call over
x402 with `4mica-credit`. It holds no Firecrawl key.

Each tool is a Firecrawl endpoint of the same name, and takes the endpoint's request body as is,
limited to the fields that keep a call within its cap: no JSON or screenshot formats or page
actions, `proxy` pinned to `basic`, and PDFs cut to the pages the cap pays for (5 for `scrape`, 1
per page of a crawl or batch scrape).

Caps are the most credits a call can use at $0.006 each, the dearest credit among the proxy's
accounts, so a call never costs more than its cap. The rest is refunded.

| Tool | Cap | Firecrawl |
| --- | --- | --- |
| `scrape` | $0.03 | `POST /v2/scrape` |
| `batch_scrape` | $0.06 | `POST /v2/batch/scrape`, up to 10 URLs |
| `batch_scrape_status` | free | `GET /v2/batch/scrape/{id}` |
| `cancel_batch_scrape` | free | `DELETE /v2/batch/scrape/{id}` |
| `crawl` | $0.06 | `POST /v2/crawl`, up to 10 pages |
| `crawl_status` | free | `GET /v2/crawl/{id}` |
| `cancel_crawl` | free | `DELETE /v2/crawl/{id}` |
| `map` | $0.006 | `POST /v2/map` |
| `search` | $0.012 | `POST /v2/search`, up to 10 results |

## Flow

1. An unpaid call gets the x402 MCP challenge: an error result whose `structuredContent` is the
   `PaymentRequired`, for the tool's cap.
2. The buyer retries with the payment in `_meta["x402/payment"]`. `@x402/mcp` settles it with the
   facilitator before anything runs (the `upfront` flow): core issues the guarantee, or refuses a
   payer without the collateral before the seller spends anything on Firecrawl.
3. The seller calls the proxy with `x-max-cost` set to the cap. The proxy answers with
   `x-proxy-cost`, what the call cost at the price of the Firecrawl plan that served it (0 on a free
   plan), and the seller pays the rest of the cap back as a `4mica-credit` guarantee from its own
   wallet to the buyer. A call that failed is refunded in full.
4. A job (`crawl`, `batch_scrape`) holds its cap until the proxy reports its final cost in
   `x-proxy-job-cost`: on a status call, or on the seller's own check every minute, so the refund
   does not wait on the buyer. A cancel answer carries no cost; the next check refunds it. A job
   still unfinished after a day, when Firecrawl drops it, keeps its cap.

A refund core refuses is retried for a day, after checkpointing or relearning the cycle when that
is why it was refused. One whose outcome is unknown is resent unchanged, so it is never paid twice.
Jobs and pending refunds live in memory, so run one instance.

The seller wallet needs 4mica collateral of its own, since each refund locks some until the
cycle commits.

## Run

Locally, with everything but Firecrawl on this machine (needs the `4mica-core` checkout beside
this repo, Docker, and Foundry):

```bash
pnpm turbo build --filter=@4mica/firecrawl-seller^...
FIRECRAWL_KEY_1=fc-... scripts/seller-stack.sh firecrawl up   # core, facilitator, Valkey, proxy, funded wallets, seller
scripts/seller-stack.sh firecrawl buyer                       # scrapes, crawls, polls until the refund
scripts/seller-stack.sh firecrawl down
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
