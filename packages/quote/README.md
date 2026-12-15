# @4mica/quote

Recognize buyers by their wallet and price each call for them: free calls, discounts, volume tiers.

```bash
npm install @4mica/quote
```

```ts
import { createQuote } from "@4mica/quote";

const quotes = createQuote({
  origin: "https://api.example.com",
  // 100 free calls a month, the next 1,000 at half price, then full price.
  rate: ({ used }) => (used < 100 ? 0 : used < 1100 ? 0.5 : 1),
  period: "month",
});
```

For each request, claim a quote, charge its price, and release it if you did not serve the request:

```ts
const quote = await quotes.claim(req, { price: 1000n });

try {
  if (quote.price > 0n) {
    const paid = await charge(req, quote.price); // your x402 code
    if (!paid.ok) {
      await quote.release();
      return send402(paid);
    }
  }
  return await serve(req);
} catch (error) {
  await quote.release(); // next to your refund, if you give one
  throw error;
}
```

A free call is served on the first request, with no 402. Releasing twice gives the call back once. Release the quote when you answer 402 as well: the buyer's paid retry claims again, and is priced again.

## Who is calling

Buyers sign in with x402's `SIGN-IN-WITH-X` header: `client.fetch(url, { signIn: true })` in `@4mica/sdk`, or `--sign-in` in the 4Mica CLI. It is a signed message, not a payment. A request without a valid one pays full price.

As in x402, a sign-in can be used again for 5 minutes, so serve your API over https. Smart-contract wallets are not supported.

Wallets cost nothing to make. To choose which wallets get your rates, check them in `preClaim`:

```ts
const quotes = createQuote({
  origin: "https://api.example.com",
  rate: ({ used }) => (used < 100 ? 0 : 1),
  preClaim: async ({ address }) => {
    if (!(await db.isCustomer(address))) throw new Error("not a customer");
  },
});
```

If it throws, nothing is counted, the quote is at full price, and the error is in `quote.refused`. A sign-in that fails its checks is refused the same way:

```ts
const quote = await quotes.claim(req, { price: 1000n });
if (quote.refused) log(quote.refused.message);
```

Calls are counted per wallet. If one user can have several, return the user's id to count per user instead:

```ts
preClaim: async ({ address }) => {
  const user = await db.userByWallet(address);
  if (!user) throw new Error("not a customer");
  return String(user.id); // all of this user's wallets share one allowance
},
```

An error from your own lookup, such as a database that is down, also refuses the claim. Throw your own error class if you need to tell them apart.

To only check who is calling, use `identify`. It counts nothing and does not run `preClaim`:

```ts
const { address, refused } = await quotes.identify(req);
```

## Options

| Option | Default | |
| --- | --- | --- |
| `origin` | required | Your API's public url. A sign-in made for another site is refused. |
| `rate` | required | Share of the full price for the next unit, given `used` and `address`. `used` includes calls still in progress. `0` is free, `1` is full price. |
| `preClaim` | none | Runs before a signed-in wallet's claim, with `address`, `request`, `price` and `units`. Throw to refuse it, or return an id to count by. |
| `period` | never | `"day"` or `"month"`: when counts start again, in UTC. |
| `store` | in memory | Where counts are kept. |

`claim` takes the full `price` of one unit in the asset's base units, and the number of `units`, such as the calls in a batch. A batch that spans tiers is priced unit by unit, up to a million units.

To tell a buyer what is left, use `quote.used`, the units claimed before this request:

```ts
if (quote.used !== undefined) {
  const left = Math.max(0, 100 - quote.used - 1);
}
```

It is `undefined` when the request was not counted: there was no valid sign-in, or `preClaim` refused it.

## Stores

The default store is lost on restart, and keeps only the 100,000 counts used last (`memoryStore({ maxKeys })` changes that). To keep counts and share them between servers, pass a connected `ioredis` or `redis` client:

```ts
import { redisStore } from "@4mica/quote";

createQuote({ store: redisStore(new Redis(process.env.REDIS_URL)), ... });
```

If several APIs share one Redis, give each its own prefix: `redisStore(client, "my-api:")`.

Any other database works with one method, `add(key, units, expiresAt)`, which adds to a count atomically and returns the new total. In SQLite:

```ts
const add = db.prepare(
  `INSERT INTO quotes VALUES (?, ?)
   ON CONFLICT (key) DO UPDATE SET units = units + excluded.units
   RETURNING units`,
);
const store = { add: async (key, units) => add.get(key, units).units };
```

If the store fails, `claim` throws, rather than charge a buyer who should have paid less.

## Calls at the same time

`used` counts a call as soon as it is claimed, so a wallet cannot use one free call twice. Two things follow:

- If a free call is released after a later call was already priced, the later price stands.
- For a price that falls with volume, a wallet can raise `used` with requests it never pays for. They count only until they are released.
