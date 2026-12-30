# API proxy

The internal proxy that sells third-party APIs (Firecrawl and X) to 4mica's sellers. It holds the
provider keys, picks the cheapest key with room for each call, enforces every plan's limits, and
tells the seller what the call cost in USD. Sellers never see keys or provider credits.

```
buyer ──x402──▶ seller (e.g. apps/firecrawl-seller) ──▶ proxy ──▶ Firecrawl, X
                 caps the call in USD, refunds the rest    picks a key, reports the USD cost
```

## A call

`<method> /{provider}/{provider path}`, for example `POST /firecrawl/v2/scrape` with Firecrawl's own
request body.

| Request header | |
| --- | --- |
| `authorization: Bearer <token>` | The seller's token; the proxy stores its SHA-256. |
| `x-invocation-id` | Unique per call; a reused id gets 409. |
| `x-payer` | The buyer, for the per-payer rate limit. |
| `x-max-cost` | The most the call may cost, in micro-USD ($1 = 1,000,000). |

The response is the provider's, with:

| Response header | |
| --- | --- |
| `x-proxy-cost` | What the call cost, in micro-USD. 0 when a free plan served it. Absent when the call never reached the provider; the whole cap when the provider reports no cost (see below). |
| `x-proxy-job-cost` | On a job follow-up (crawl status and the like), the job's final cost once it has finished. It replaces what the starting call reported. |

Refusals come as `{ "code", "message" }`: 429 `payer_rate_limited`, 429 `capacity_exhausted` (no key
has room), 503 `capacity_exhausted` (the provider says the account is out of credits), 503
`job_unavailable` (the key running a job was disabled).

A 429 has a `retry-after` header, and `retry_after` in the body, with the seconds to wait. Both are
left out if the proxy does not know, for example when the monthly quota is used up.

### A provider that reports no cost

X's responses do not say what they cost, so a successful call holds its whole cap against the
account's quota until the seller, which knows X's prices, reports the cost:

`POST /invocations/{x-invocation-id}/cost` with `{ "cost": <micro-USD> }` and the seller's token.

It answers 204 and moves the quota from the cap to the cost, which may be above the cap. Each call
can be reported once, by the seller that made it: 404 `unknown_invocation` for another's, 409
`cost_not_reportable` for a call already reported, one that did not succeed, or one whose provider
reports its own cost.

## How a key is picked

An **account** is one plan bought from a provider; its **credentials** are API keys on it, and they
share the account's limits. For each call the proxy:

1. Sorts the provider's enabled keys by what a credit costs on their plan, cheapest first, in random
   order within a price. A credit costs `price_cents / limits.monthly_quota`; a free plan's costs
   nothing.
2. Converts `x-max-cost` into credits on that plan and tries to take, in one atomic Valkey script,
   everything the call needs: a slot in the payer's per-minute limit, every limit of the call's rate bucket,
   a concurrency slot, and the credits from the monthly quota. If any check fails nothing is taken,
   and the next key is tried. A payer over its limit is refused straight away.
3. Calls the provider and releases the concurrency slot. The quota is corrected from the credits
   held to the credits used, and `x-proxy-cost` is the credits used times the plan's credit price.

A provider's `credit_price` (micro-USD, Firecrawl's is $0.002) stands in where a plan's own price
can't be derived: it sizes the credits held on a free plan, and prices a paid plan that has no
monthly quota. A 429 from the provider cools that key down for `Retry-After` (60 s by default); a
402 cools it down for an hour.

A pay-per-use account (X) has no credits of its own, so its credit is a micro-dollar: to spend up to
$50 a month, set `price_cents` to 5000 and `monthly_quota` to 50000000. Raise both together.

Jobs (Firecrawl crawl, batch scrape, extract, agent) are pinned to the key that started them. Their
follow-ups cost nothing; the first follow-up that shows a final state settles the job's cost and
corrects the quota of the month it started in.

## Data

Postgres holds `sellers`, `accounts`, `credentials`, `invocations` (one row per call, with its
outcome and cost in credits) and `jobs`. Valkey holds every counter: rates, concurrency slots,
monthly quotas and cooldowns. Losing Valkey resets the month's quotas.

Keys are not stored: a credential names the environment variable that holds its key.

```sql
insert into sellers (name, token_hash) values ('firecrawl-seller', '<sha256 hex of the token>');
insert into accounts (provider, name, price_cents, limits) values ('firecrawl', 'free', 0, '{
  "rates": { "scrape": [{ "max": 10, "per_secs": 60 }], "crawl": [{ "max": 1, "per_secs": 60 }] },
  "concurrency": { "browser": 2 },
  "monthly_quota": 500
}');
insert into credentials (account_id, key_env) values (1, 'FIRECRAWL_KEY_1');
```

Rate bucket and concurrency class names come from the provider's routes in `src/providers/`. A
limit an account leaves out is not enforced.

A bucket can have several limits, and a call must pass all of them. X has one path for all its tools,
so its route reads the tool's name from the request body and uses it as the bucket. Tools without
their own entry share the `mcp` bucket:

```json
"rates": {
  "search_posts_all": [{ "max": 300, "per_secs": 900 }, { "max": 1, "per_secs": 1 }],
  "mcp": [{ "max": 60, "per_secs": 60 }]
}
```

## Run

| Variable | Default | |
| --- | --- | --- |
| `DATABASE_URL` | | Postgres; migrations run at startup. |
| `VALKEY_URL` | | |
| `HOST`, `PORT` | `0.0.0.0`, `8090` | |
| `PAYER_RATE_PER_MINUTE` | 60 | Calls per buyer per provider. |
| each credential's `key_env` | | The provider key itself. |

A `.env` in the directory it runs from is read at startup; `.env.example` has local values.

```bash
cp .env.example .env
cargo run -p proxy-4mica
cargo run -p proxy-migration -- status   # or up, down, fresh
```

`scripts/seller-stack.sh firecrawl|x up` runs it locally with a seeded account, beside 4mica core and
the seller.

## Test

```bash
cargo test -p proxy-4mica                                   # unit tests
docker exec 4mica-pg createdb -U postgres proxy_test        # once
TEST_VALKEY_URL=redis://127.0.0.1:6379/15 \
TEST_DATABASE_URL=postgres://postgres:qwerty123456@localhost:5432/proxy_test \
  cargo test -p proxy-4mica --tests -- --ignored
```

- `tests/selection.rs` races hundreds of calls for keys in memory against a real Valkey: cheapest
  first, falling over, no limit overshot, cooldowns, the per-payer limit.
- `tests/forward.rs` runs the HTTP handler against Postgres, Valkey and a fake provider.

`TEST_VALKEY_URL` must select a database other than 0; the tests empty it at the start of each run.
