import { describe, expect, it, vi } from "vitest";
import { SpendLimitError } from "@/errors";
import { type FetchContext, payingFetch, SpendLimiter } from "@/facade/fetch";
import type { PaymentRecord } from "@/facade/models";
import type { PaymentProtocol, PaymentTerms } from "@/facade/protocols/types";
import { x402Protocol } from "@/facade/protocols/x402";
import { httpTransport } from "@/facade/transports/http";
import { base64ToUtf8, utf8ToBase64 } from "@/x402/base64";
import {
  fakeClient,
  fakeSession,
  SELLER,
  USDC,
  USDT,
  USER,
} from "./helpers/facade";

const URL_ = "https://api.example.com/data";

const entry = (overrides: Record<string, unknown> = {}) => ({
  scheme: "4mica-credit",
  network: "eip155:84532",
  asset: USDC,
  amount: "10000",
  payTo: SELLER,
  ...overrides,
});

const v2Challenge = (accepts: unknown[]) =>
  new Response("{}", {
    status: 402,
    headers: {
      "PAYMENT-REQUIRED": utf8ToBase64(
        JSON.stringify({
          x402Version: 2,
          resource: { url: URL_ },
          accepts,
        }),
      ),
    },
  });

const v1Challenge = (accepts: unknown[]) =>
  new Response(JSON.stringify({ x402Version: 1, accepts }), {
    status: 402,
    headers: { "content-type": "application/json" },
  });

function seller(challenge: () => Response) {
  const calls: Request[] = [];
  const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
    const request = input as Request;
    calls.push(request);
    const paid =
      request.headers.has("PAYMENT-SIGNATURE") ||
      request.headers.has("X-PAYMENT");
    return paid ? new Response("ok") : challenge();
  });
  return { calls, fetchFn: fetchFn as unknown as typeof fetch };
}

function context(
  fetchFn: typeof fetch,
  options: {
    protocols?: PaymentProtocol[];
    limiter?: SpendLimiter;
    fake?: ReturnType<typeof fakeClient>;
  } = {},
) {
  const session = fakeSession(options.fake ?? fakeClient());
  const records: PaymentRecord[] = [];
  const ctx: FetchContext = {
    fetchFn,
    protocols: options.protocols ?? [x402Protocol],
    sessionFor: (caip2) => (caip2 === session.caip2 ? session : undefined),
    limiter: options.limiter ?? new SpendLimiter(),
    record: (_res, payment) => records.push(payment),
  };
  return { ctx, records, session };
}

const readTerms = async (response: Response) =>
  x402Protocol.terms(await httpTransport.required(response));

const signed = async (
  terms: PaymentTerms,
  client: Parameters<typeof x402Protocol.pay>[1],
) => {
  const { payment, reqId } = await x402Protocol.pay(terms, client);
  return {
    headers: httpTransport.attach(new Request(URL_), payment).headers,
    reqId,
  };
};

describe("x402 over HTTP", () => {
  it("reads 4mica-credit terms from a v2 header and skips other schemes", async () => {
    const terms = await readTerms(
      v2Challenge([entry({ scheme: "exact" }), entry()]),
    );
    expect(terms).toHaveLength(1);
    expect(terms[0]).toMatchObject({
      protocol: "x402",
      network: "eip155:84532",
      asset: USDC,
      amount: 10_000n,
      payTo: SELLER,
    });
  });

  it("reads v1 bodies with either amount field, and normalizes shorthand networks", async () => {
    const terms = await readTerms(
      v1Challenge([
        entry({
          amount: undefined,
          maxAmountRequired: "5",
          network: "base-sepolia",
        }),
        entry(),
      ]),
    );
    expect(terms.map((t) => [t.amount, t.network])).toEqual([
      [5n, "eip155:84532"],
      [10_000n, "eip155:84532"],
    ]);
  });

  it("ignores responses that are not x402", async () => {
    expect(await readTerms(new Response("nope", { status: 402 }))).toEqual([]);
    expect(
      await readTerms(
        new Response("{}", {
          status: 402,
          headers: { "PAYMENT-REQUIRED": "!!not base64!!" },
        }),
      ),
    ).toEqual([]);
  });

  it("pays v2 in PAYMENT-SIGNATURE and v1 in X-PAYMENT", async () => {
    const fake = fakeClient();
    const [v2] = await readTerms(v2Challenge([entry()]));
    const { headers: v2Headers, reqId } = await signed(v2, fake.asClient);
    const v2Envelope = JSON.parse(
      base64ToUtf8(v2Headers.get("PAYMENT-SIGNATURE") as string),
    );
    expect(BigInt(v2Envelope.payload.payload.req_id)).toBe(reqId);
    expect(v2Envelope.x402Version).toBe(2);
    expect(v2Envelope.accepted.payTo).toBe(SELLER);
    expect(v2Envelope.payload.payload.user_address.toLowerCase()).toBe(
      USER.toLowerCase(),
    );

    const [v1] = await readTerms(v1Challenge([entry()]));
    const { headers: v1Headers } = await signed(v1, fake.asClient);
    expect(v1Headers.has("PAYMENT-SIGNATURE")).toBe(false);
    const v1Envelope = JSON.parse(
      base64ToUtf8(v1Headers.get("X-PAYMENT") as string),
    );
    expect(v1Envelope).toMatchObject({
      x402Version: 1,
      scheme: "4mica-credit",
    });
  });

  it("signs a valid v2 option that sits beside malformed ones", async () => {
    const terms = await readTerms(
      v2Challenge([
        "junk",
        { scheme: "exact", network: "eip155:8453" },
        entry(),
      ]),
    );
    expect(terms).toHaveLength(1);
    const { headers } = await signed(terms[0], fakeClient().asClient);
    const envelope = JSON.parse(
      base64ToUtf8(headers.get("PAYMENT-SIGNATURE") as string),
    );
    expect(envelope.accepted).toMatchObject({
      scheme: "4mica-credit",
      payTo: SELLER,
    });
  });
});

describe("paying fetch", () => {
  it("passes non-402 responses through without paying", async () => {
    const fetchFn = vi.fn(
      async () => new Response("free"),
    ) as unknown as typeof fetch;
    const { ctx, records } = context(fetchFn);
    const res = await payingFetch(ctx, URL_);
    expect(await res.text()).toBe("free");
    expect(records).toEqual([]);
  });

  it("passes a 402 it cannot pay through untouched", async () => {
    const { fetchFn, calls } = seller(() =>
      v2Challenge([entry({ network: "eip155:8453" })]),
    );
    const { ctx } = context(fetchFn);
    const res = await payingFetch(ctx, URL_);
    expect(res.status).toBe(402);
    expect(calls).toHaveLength(1);
  });

  it("pays once, retries once with the same request, and records it", async () => {
    const { fetchFn, calls } = seller(() => v2Challenge([entry()]));
    const { ctx, records } = context(fetchFn);
    const res = await payingFetch(ctx, URL_, {
      method: "POST",
      body: "payload",
      headers: { "x-app": "1" },
    });
    expect(await res.text()).toBe("ok");
    expect(calls).toHaveLength(2);
    expect(calls[1].method).toBe("POST");
    expect(calls[1].headers.get("x-app")).toBe("1");
    expect(await calls[1].text()).toBe("payload");
    expect(records).toEqual([
      {
        protocol: "x402",
        network: "eip155:84532",
        asset: { symbol: "USDC", address: USDC, decimals: 6 },
        amount: "0.01",
        amountRaw: 10_000n,
        payTo: SELLER,
      },
    ]);
  });

  it("never loops on a second 402, and does not count it", async () => {
    const challenge = () => v2Challenge([entry({ amount: "600000" })]);
    const fetchFn = vi.fn(async () => challenge()) as unknown as typeof fetch;
    const limiter = new SpendLimiter({ total: "1 USDC" });
    const { ctx, records } = context(fetchFn, { limiter });
    const res = await payingFetch(ctx, URL_);
    expect(res.status).toBe(402);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(records).toEqual([]);
    // Released: a 0.6 USDC payment still fits the 1 USDC total.
    const ok = seller(challenge);
    await payingFetch({ ...ctx, fetchFn: ok.fetchFn }, URL_);
    expect(ok.calls).toHaveLength(2);
  });

  describe("when the seller refuses the payment", () => {
    const CYCLE = `0x${"33".repeat(32)}`;
    const settleRefused = (errorReason: string, details?: unknown) =>
      new Response("{}", {
        status: 402,
        headers: {
          "PAYMENT-RESPONSE": utf8ToBase64(
            JSON.stringify({
              success: false,
              errorReason,
              extra: details ? { retryable: false, details } : {},
            }),
          ),
        },
      });
    const verifyRefused = (error: string) =>
      new Response("{}", {
        status: 402,
        headers: {
          "PAYMENT-REQUIRED": utf8ToBase64(
            JSON.stringify({
              x402Version: 2,
              error,
              resource: { url: URL_ },
              accepts: [entry()],
            }),
          ),
        },
      });
    /** A seller that answers unpaid requests with the 402, and paid ones with `answers` in order, then "ok". */
    function refusing(...answers: (() => Response)[]) {
      const calls: Request[] = [];
      const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
        const request = input as Request;
        calls.push(request);
        if (!request.headers.has("PAYMENT-SIGNATURE")) {
          return v2Challenge([entry()]);
        }
        return answers.shift()?.() ?? new Response("ok");
      }) as unknown as typeof fetch;
      return { calls, fetchFn };
    }
    const reqIdOf = (request: Request) => {
      const envelope = JSON.parse(
        base64ToUtf8(request.headers.get("PAYMENT-SIGNATURE") ?? ""),
      );
      return envelope.payload.payload.req_id as string;
    };

    it("checkpoints the cycle core names, then pays again under the same request id", async () => {
      const { calls, fetchFn } = refusing(() =>
        settleRefused("invalid_4mica_credit_checkpoint_required", {
          cycle_id: CYCLE,
          cycle_id_text: "7",
          asset_address: USDC,
          payer: USER,
          uncheckpointed: 64,
          max_uncheckpointed: 64,
        }),
      );
      const fake = fakeClient();
      const { ctx, records } = context(fetchFn, { fake });
      const res = await payingFetch(ctx, URL_);
      expect(await res.text()).toBe("ok");
      expect(calls).toHaveLength(3);
      expect(fake.client.payment.checkpointCycle).toHaveBeenCalledWith(
        USDC,
        CYCLE,
      );
      expect(reqIdOf(calls[2])).toBe(reqIdOf(calls[1]));
      expect(records).toHaveLength(1);
    });

    it("sends the request body again with the payment after a recovery", async () => {
      const { calls, fetchFn } = refusing(() =>
        verifyRefused("invalid_4mica_credit_cycle_mismatch"),
      );
      const { ctx } = context(fetchFn);
      const res = await payingFetch(ctx, URL_, {
        method: "POST",
        body: '{"method":"eth_blockNumber"}',
      });
      expect(await res.text()).toBe("ok");
      expect(calls).toHaveLength(3);
      for (const call of calls) {
        expect(await call.text()).toBe('{"method":"eth_blockNumber"}');
      }
    });

    it("relearns the cycle when the payment is refused before settling", async () => {
      const { calls, fetchFn } = refusing(() =>
        verifyRefused("invalid_4mica_credit_cycle_mismatch"),
      );
      const fake = fakeClient();
      const { ctx } = context(fetchFn, { fake });
      const res = await payingFetch(ctx, URL_);
      expect(res.status).toBe(200);
      expect(calls).toHaveLength(3);
      expect(fake.client.payment.activeCycle).toHaveBeenCalledWith(USDC);
    });

    it("recovers once: a second refusal goes back to the caller, and the amount is released", async () => {
      const stale = () => settleRefused("invalid_4mica_credit_stale_timestamp");
      const { calls, fetchFn } = refusing(stale, stale);
      const limiter = new SpendLimiter({ total: "0.01 USDC" });
      const { ctx, records } = context(fetchFn, { limiter });
      const res = await payingFetch(ctx, URL_);
      expect(res.status).toBe(402);
      expect(calls).toHaveLength(3);
      expect(records).toEqual([]);
      // The reservation was released, so a payment of the whole total still fits.
      const ok = seller(() => v2Challenge([entry()]));
      await payingFetch({ ...ctx, fetchFn: ok.fetchFn }, URL_);
      expect(ok.calls).toHaveLength(2);
    });

    it("does not sign again for a refusal the payer cannot fix", async () => {
      const { calls, fetchFn } = refusing(() =>
        settleRefused("invalid_4mica_credit_amount_mismatch"),
      );
      const fake = fakeClient();
      const { ctx } = context(fetchFn, { fake });
      const res = await payingFetch(ctx, URL_);
      expect(res.status).toBe(402);
      expect(calls).toHaveLength(2);
      expect(fake.client.signPayment).toHaveBeenCalledTimes(1);
    });

    it("returns the refusal when the recovery itself fails", async () => {
      const { calls, fetchFn } = refusing(() =>
        settleRefused("invalid_4mica_credit_checkpoint_required"),
      );
      const fake = fakeClient();
      fake.client.payment.checkpointActiveCycle.mockRejectedValue(
        new Error("core is down"),
      );
      const { ctx } = context(fetchFn, { fake });
      const res = await payingFetch(ctx, URL_);
      expect(res.status).toBe(402);
      expect(calls).toHaveLength(2);
    });
  });

  describe("when the paid request comes back", () => {
    const settlement = (success: boolean) => ({
      "PAYMENT-RESPONSE": utf8ToBase64(JSON.stringify({ success })),
    });
    const answering = (answer: () => Response) =>
      vi.fn(async (input: RequestInfo | URL) =>
        (input as Request).headers.has("PAYMENT-SIGNATURE")
          ? answer()
          : v2Challenge([entry({ amount: "600000" })]),
      ) as unknown as typeof fetch;

    it("does not record a seller error, and keeps the amount reserved", async () => {
      const failing = answering(() => new Response("boom", { status: 500 }));
      const limiter = new SpendLimiter({ total: "1 USDC" });
      const { ctx, records } = context(failing, { limiter });
      const res = await payingFetch(ctx, URL_);
      expect(res.status).toBe(500);
      expect(records).toEqual([]);
      await expect(payingFetch(ctx, URL_)).rejects.toMatchObject({
        limit: "total",
      });
    });

    it("records a seller error that says it settled", async () => {
      const charged = answering(
        () => new Response("boom", { status: 500, headers: settlement(true) }),
      );
      const { ctx, records } = context(charged);
      await payingFetch(ctx, URL_);
      expect(records).toHaveLength(1);
    });

    it("does not record a success that says it did not settle", async () => {
      const free = answering(
        () => new Response("ok", { headers: settlement(false) }),
      );
      const { ctx, records } = context(free);
      await payingFetch(ctx, URL_);
      expect(records).toEqual([]);
    });

    it("reads the v1 header too, and ignores one it cannot parse", async () => {
      const settledBy = (headers: Record<string, string>) =>
        x402Protocol.settled(
          httpTransport.report(new Response("", { headers })),
        );
      expect(
        settledBy({
          "X-PAYMENT-RESPONSE": settlement(true)["PAYMENT-RESPONSE"],
        }),
      ).toBe(true);
      expect(settledBy({ "PAYMENT-RESPONSE": "not base64 json" })).toBe(
        undefined,
      );
      expect(settledBy({})).toBeUndefined();
    });
  });

  it("releases the reservation when signing fails", async () => {
    const challenge = () => v2Challenge([entry({ amount: "600000" })]);
    const { fetchFn, calls } = seller(challenge);
    const fake = fakeClient();
    fake.client.signPayment.mockRejectedValueOnce(new Error("user rejected"));
    const limiter = new SpendLimiter({ total: "1 USDC" });
    const { ctx } = context(fetchFn, { limiter, fake });
    await expect(payingFetch(ctx, URL_)).rejects.toThrow("user rejected");
    expect(calls).toHaveLength(1);
    // Released: a 0.6 USDC payment still fits the 1 USDC total.
    await expect(payingFetch(ctx, URL_)).resolves.toMatchObject({
      status: 200,
    });
  });

  it("keeps the reservation when the paid request fails in transit", async () => {
    const challenge = () => v2Challenge([entry({ amount: "600000" })]);
    const dropped = vi.fn(async (input: RequestInfo | URL) => {
      if ((input as Request).headers.has("PAYMENT-SIGNATURE")) {
        throw new TypeError("fetch failed");
      }
      return challenge();
    }) as unknown as typeof fetch;
    const limiter = new SpendLimiter({ total: "1 USDC" });
    const { ctx } = context(dropped, { limiter });
    await expect(payingFetch(ctx, URL_)).rejects.toThrow("fetch failed");
    // The seller may have redeemed it, so 0.6 USDC more would pass the total.
    const ok = seller(challenge);
    await expect(
      payingFetch({ ...ctx, fetchFn: ok.fetchFn }, URL_),
    ).rejects.toMatchObject({ limit: "total" });
    expect(ok.calls).toHaveLength(1);
  });

  it("refuses over the default 1 USDC per payment, signing nothing", async () => {
    const { fetchFn, calls } = seller(() =>
      v2Challenge([entry({ amount: "2000000" })]),
    );
    const fake = fakeClient();
    const { ctx } = context(fetchFn, { fake });
    await expect(payingFetch(ctx, URL_)).rejects.toMatchObject({
      limit: "perPayment",
    });
    expect(calls).toHaveLength(1);
    expect(fake.client.signPayment).not.toHaveBeenCalled();
  });

  it("refuses assets no perPayment limit names, and payees not allowed", async () => {
    const usdt = seller(() => v2Challenge([entry({ asset: USDT })]));
    await expect(
      payingFetch(context(usdt.fetchFn).ctx, URL_),
    ).rejects.toMatchObject({ limit: "assets" });

    const other = seller(() => v2Challenge([entry()]));
    const limiter = new SpendLimiter({ payTo: [USER] });
    await expect(
      payingFetch(context(other.fetchFn, { limiter }).ctx, URL_),
    ).rejects.toMatchObject({ limit: "payTo" });
  });

  it("enforces the session total across payments", async () => {
    const { fetchFn } = seller(() =>
      v2Challenge([entry({ amount: "400000" })]),
    );
    const limiter = new SpendLimiter({ total: "1 USDC" });
    const { ctx } = context(fetchFn, { limiter });
    await payingFetch(ctx, URL_);
    await payingFetch(ctx, URL_);
    await expect(payingFetch(ctx, URL_)).rejects.toThrow(SpendLimitError);
  });

  it("holds the session total when payments run concurrently", async () => {
    const { fetchFn } = seller(() =>
      v2Challenge([entry({ amount: "400000" })]),
    );
    const limiter = new SpendLimiter({ total: "1 USDC" });
    const { ctx } = context(fetchFn, { limiter });
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => payingFetch(ctx, URL_)),
    );
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "fulfilled",
      "rejected",
    ]);
  });

  it("allows a second asset when perPayment names it", async () => {
    const { fetchFn, calls } = seller(() =>
      v2Challenge([entry({ asset: USDT })]),
    );
    const limiter = new SpendLimiter({ perPayment: ["1 USDC", "2 USDT"] });
    await payingFetch(context(fetchFn, { limiter }).ctx, URL_);
    expect(calls).toHaveLength(2);
  });

  describe("with a second protocol", () => {
    const fakeProtocol = (name: string, amount: bigint): PaymentProtocol => ({
      name,
      transports: x402Protocol.transports,
      terms: () => [
        {
          protocol: name,
          network: "eip155:84532",
          asset: USDC,
          amount,
          payTo: SELLER,
          offer: undefined,
        } satisfies PaymentTerms,
      ],
      pay: vi.fn(async () => ({ payment: { x402Version: 2 } })),
      settled: () => undefined,
    });

    it("prefers protocols in the given order", async () => {
      const first = fakeProtocol("first", 10n);
      const second = fakeProtocol("second", 10n);
      const { fetchFn } = seller(() => new Response("", { status: 402 }));
      const { ctx, records } = context(fetchFn, {
        protocols: [second, first],
      });
      await payingFetch(ctx, URL_);
      expect(records[0].protocol).toBe("second");
      expect(first.pay).not.toHaveBeenCalled();
    });

    it("falls back to the next option when the first breaks a limit", async () => {
      const pricey = fakeProtocol("pricey", 5_000_000n);
      const cheap = fakeProtocol("cheap", 10n);
      const { fetchFn } = seller(() => new Response("", { status: 402 }));
      const { ctx, records } = context(fetchFn, {
        protocols: [pricey, cheap],
      });
      await payingFetch(ctx, URL_);
      expect(records[0].protocol).toBe("cheap");
      expect(pricey.pay).not.toHaveBeenCalled();
    });
  });

  it("rejects malformed limits up front", () => {
    expect(() => new SpendLimiter({ perPayment: "1" })).toThrow();
    expect(() => new SpendLimiter({ total: 5 as never })).toThrow();
  });
});
