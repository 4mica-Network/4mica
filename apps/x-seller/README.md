# X seller

X's own MCP server (`https://api.x.com/mcp`), resold through the API proxy (`apps/proxy`) and paid
per call over x402 with `4mica-credit`. It holds no X key.

**Internal use only for now.** The X Developer Agreement (III.A d, e) does not allow giving third
parties access to the API without X's approval. Do not open this to buyers before X gives it.

Tools, schemas, results and UI resources are X's, relayed as they come, so new tools appear by
themselves. The differences:

- Read-only: the connection uses X's `read_only=true`, which leaves out tools that change anything.
- `get_usage_credits` is hidden by name. It would show buyers the balance of our X account.
- Calls are paid for. The result's `_meta["4mica/charge"]` says what the call cost and what was
  refunded, in the asset's smallest unit:
  `{ "cap": "30000", "cost": "10000", "refund": "20000", "status": "settled" }`. The status is
  `refund_pending` if the refund has not gone through yet.

The key is app-only, so tools that need a signed-in user (`get_users_me`, bookmarks) are hidden too.
X's tool list does not mark them; its public [API spec](https://api.x.com/2/openapi.json) does, and
the seller reads it every hour. If the spec can't be read, the last one is used; before the first,
those tools are listed, and calls to them fail and are refunded.

## Price

X does not say what a call cost, so `src/pricing.ts` works it out from
[X's price list](https://docs.x.com/x-api/getting-started/pricing).

- **Cap**, settled before the call: $0.03 for each item asked for, by `max_results` (or its default)
  or the number of ids. It leaves room for the authors and referenced posts X attaches and bills.
- **Cost**: $0.005 a post or news story and $0.01 a user or anything else, counting what X attached.
  Recent counts ($0.005) and trends ($0.01) are flat. A failed call costs nothing.

The rest of the cap is refunded. A call that costs more than its cap is logged, and the seller pays
the difference. X does not charge twice for an item in a UTC day, so the real cost can be a little
lower.

The seller reports each cost to the proxy, which corrects the X account's monthly quota.

Payments and refunds work as in the [Firecrawl seller](../firecrawl-seller/README.md#flow). Pending
refunds live in memory, so run one instance.

## Run

Locally, with everything but X on this machine (needs the `4mica-core` checkout beside this repo,
Docker, and Foundry):

```bash
pnpm turbo build --filter=@4mica/x-seller^...
X_KEY_1=... scripts/seller-stack.sh x up   # or put the app-only bearer token in apps/proxy/.env
scripts/seller-stack.sh x buyer            # looks one user up; X charges $0.01
scripts/seller-stack.sh x down
```

Against your own proxy and a hosted facilitator, fill in `.env` from `.env.example` and run
`pnpm --filter @4mica/x-seller dev`.
