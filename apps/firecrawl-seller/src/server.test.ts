import { SupportedTokensResponse } from "@4mica/sdk";
import type { Network, PaymentPayload, PaymentRequirements } from "@4mica/x402";
import { FourMicaEvmScheme, x402ResourceServer } from "@4mica/x402/server";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FacilitatorClient } from "@x402/core/server";
import { createx402MCPClient } from "@x402/mcp";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  amountOf,
  type Billing,
  perDollarRequirements,
  type RefundOutcome,
} from "./billing.js";
import type { ProxyCall, ProxyResult } from "./proxy.js";
import { FirecrawlSeller } from "./server.js";

const NETWORK: Network = "eip155:84532";
const USDC = "0x2222222222222222222222222222222222222222";
const SELLER = "0x5555555555555555555555555555555555555555";
const BUYER = "0x1111111111111111111111111111111111111111";
const CRAWL = "6f1b3c1e-0f6a-4d35-9a57-2a6f0f6b9d10";

/** The whole MCP flow in process: the real x402 MCP client and wrapper, a fake facilitator and proxy. */
async function connect(proxy: (call: ProxyCall) => ProxyResult) {
  vi.spyOn(
    FourMicaEvmScheme as unknown as {
      loadSupportedTokens: () => Promise<SupportedTokensResponse>;
    },
    "loadSupportedTokens",
  ).mockResolvedValue(
    new SupportedTokensResponse(84532, [
      { symbol: "USDC", address: USDC, decimals: 6 },
    ]),
  );
  // In order, to check the cap is settled before Firecrawl is called.
  const steps: string[] = [];
  const settle = vi.fn(async () => {
    steps.push("settle");
    return {
      success: true,
      transaction: "0xabc",
      network: NETWORK,
      payer: BUYER,
    };
  });
  const facilitator: FacilitatorClient = {
    getSupported: async () => ({
      kinds: [{ x402Version: 2, scheme: "4mica-credit", network: NETWORK }],
      extensions: [],
      signers: {},
    }),
    verify: async () => ({ isValid: true, payer: BUYER }),
    settle,
  };
  const server = new x402ResourceServer(facilitator).register(
    NETWORK,
    new FourMicaEvmScheme(),
  );
  await server.initialize();
  const perDollar = await perDollarRequirements(server, NETWORK, SELLER);

  const signRefund = vi.fn(
    async (cap: PaymentRequirements, buyer: string, amount: bigint) =>
      ({
        x402Version: 2,
        resource: {
          url: "mcp://firecrawl/refund",
          description: "",
          mimeType: "",
        },
        accepted: { ...cap, payTo: buyer, amount: amount.toString() },
        payload: {},
      }) satisfies PaymentPayload,
  );
  const sendRefund = vi.fn(
    async (_refund: PaymentPayload): Promise<RefundOutcome> => ({
      status: "paid",
    }),
  );
  const billing: Billing = {
    server,
    amount: (micros) => amountOf(perDollar, micros),
    cap: (micros) => ({ ...perDollar, amount: amountOf(perDollar, micros) }),
    signRefund,
    sendRefund,
  };
  const calls: ProxyCall[] = [];
  const seller = new FirecrawlSeller(billing, async (call) => {
    steps.push(`${call.method} ${call.path}`);
    calls.push(call);
    return proxy(call);
  });
  const mcp = seller.mcpServer();

  const client = createx402MCPClient({
    name: "buyer",
    version: "0.0.0",
    // The fake scheme names no default asset for the spend caps to price.
    spendControls: false,
    schemes: [
      {
        network: NETWORK,
        client: {
          scheme: "4mica-credit",
          createPaymentPayload: async (x402Version) => ({
            x402Version,
            payload: { signature: "0x", payload: { user_address: BUYER } },
          }),
        },
      },
    ],
  });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverSide);
  await client.connect(clientSide);
  return {
    client,
    steps,
    settle,
    signRefund,
    sendRefund,
    calls,
    sweep: () => seller.sweep(),
  };
}

const texts = (result: { content: unknown[] }) =>
  result.content.map((item) => (item as { text: string }).text);

/** The amounts refunded to the buyer, in the order they were signed. */
const signed = (signRefund: { mock: { calls: unknown[][] } }) =>
  signRefund.mock.calls.map(([, buyer, amount]) => `${buyer} ${amount}`);

const ok = (text: string, cost: number): ProxyResult => ({
  ok: true,
  status: 200,
  text,
  cost,
});

describe("firecrawl seller", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("settles a scrape's cap before calling Firecrawl, then refunds what it did not use", async () => {
    const { client, steps, signRefund, calls } = await connect(() =>
      ok('{"success":true}', 2000),
    );

    const result = await client.callTool("scrape", {
      url: "https://example.com",
    });

    expect(result.paymentMade).toBe(true);
    expect(result.paymentResponse?.success).toBe(true);
    expect(steps).toEqual(["settle", "POST /v2/scrape"]);
    expect(calls[0]).toMatchObject({
      payer: BUYER,
      maxCost: 30_000,
      body: {
        url: "https://example.com",
        proxy: "basic",
        parsers: [{ type: "pdf", maxPages: 5 }],
      },
    });
    expect(signed(signRefund)).toEqual([`${BUYER} 28000`]);
    expect(texts(result)).toEqual([
      '{"success":true}',
      "Cost 2000 of a 30000 cap; refunded 28000.",
    ]);
  });

  it("refunds the whole cap of a call a free plan served", async () => {
    const { client, signRefund } = await connect(() =>
      ok('{"success":true}', 0),
    );

    const result = await client.callTool("scrape", {
      url: "https://example.com",
    });

    expect(signed(signRefund)).toEqual([`${BUYER} 30000`]);
    expect(texts(result)[1]).toBe("Cost 0 of a 30000 cap; refunded 30000.");
  });

  it("refunds the whole cap of a call Firecrawl failed", async () => {
    const { client, settle, signRefund } = await connect(() => ({
      ok: false,
      status: 400,
      text: "bad url",
      cost: 0,
    }));

    const result = await client.callTool("scrape", {
      url: "https://example.com",
    });

    expect(result.isError).toBe(true);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(signed(signRefund)).toEqual([`${BUYER} 30000`]);
    expect(texts(result)).toEqual([
      "Firecrawl failed (400): bad url",
      "Cost 0 of a 30000 cap; refunded 30000.",
    ]);
  });

  it("does not call Firecrawl for a payment core would not guarantee", async () => {
    const { client, settle, calls, signRefund } = await connect(() =>
      ok('{"success":true}', 2000),
    );
    settle.mockResolvedValueOnce({
      success: false,
      errorReason: "invalid_4mica_credit_insufficient_funds",
      transaction: "",
      network: NETWORK,
      payer: BUYER,
    } as never);

    const result = await client.callTool("scrape", {
      url: "https://example.com",
    });

    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
    expect(signRefund).not.toHaveBeenCalled();
  });

  it("signs a refused refund anew on the next sweep", async () => {
    const { client, signRefund, sendRefund, sweep } = await connect(() =>
      ok('{"success":true}', 2000),
    );
    sendRefund.mockResolvedValueOnce({
      status: "refused",
      reason: "invalid_4mica_credit_checkpoint_required",
    });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await client.callTool("scrape", {
      url: "https://example.com",
    });
    expect(texts(result)[1]).toBe(
      "Cost 2000 of a 30000 cap; the refund of 28000 is pending and will be retried.",
    );

    await sweep();
    await sweep();
    expect(signed(signRefund)).toEqual([`${BUYER} 28000`, `${BUYER} 28000`]);
    expect(sendRefund).toHaveBeenCalledTimes(2);
    expect(sendRefund.mock.calls[1]?.[0]).not.toBe(
      sendRefund.mock.calls[0]?.[0],
    );
  });

  it.each<[string, () => Promise<RefundOutcome>]>([
    [
      "could not reach the facilitator",
      () => Promise.reject(new Error("timeout")),
    ],
    [
      "may have issued it",
      async () => ({ status: "unknown", reason: "unexpected_settle_error" }),
    ],
  ])("resends the same refund when it %s", async (_case, firstAnswer) => {
    const { client, signRefund, sendRefund, sweep } = await connect(() =>
      ok('{"success":true}', 2000),
    );
    sendRefund.mockImplementationOnce(firstAnswer);
    vi.spyOn(console, "error").mockImplementation(() => {});

    await client.callTool("scrape", { url: "https://example.com" });
    await sweep();
    await sweep();

    expect(signRefund).toHaveBeenCalledTimes(1);
    expect(sendRefund).toHaveBeenCalledTimes(2);
    expect(sendRefund.mock.calls[1]?.[0]).toBe(sendRefund.mock.calls[0]?.[0]);
  });

  it("stops at a resent refund core refuses for a reason it checks before finding the first", async () => {
    const { client, signRefund, sendRefund, sweep } = await connect(() =>
      ok('{"success":true}', 2000),
    );
    sendRefund
      .mockResolvedValueOnce({
        status: "unknown",
        reason: "unexpected_settle_error",
      })
      .mockResolvedValueOnce({
        status: "refused",
        reason: "invalid_4mica_credit_cycle_mismatch",
      });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await client.callTool("scrape", { url: "https://example.com" });
    await sweep();
    await sweep();

    expect(signRefund).toHaveBeenCalledTimes(1);
    expect(sendRefund).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledWith(
      "refund may have been paid; check by hand:",
      expect.anything(),
    );
  });

  it("gives up on a refund still not paid after a day", async () => {
    const { client, sendRefund, sweep } = await connect(() =>
      ok('{"success":true}', 2000),
    );
    sendRefund.mockResolvedValue({ status: "refused", reason: "no credit" });
    vi.spyOn(console, "error").mockImplementation(() => {});

    await client.callTool("scrape", { url: "https://example.com" });
    await sweep();
    expect(sendRefund).toHaveBeenCalledTimes(2);

    const dayLater = Date.now() + 24 * 60 * 60 * 1000 + 1;
    vi.spyOn(Date, "now").mockReturnValue(dayLater);
    await sweep();
    await sweep();
    expect(sendRefund).toHaveBeenCalledTimes(2);
  });

  it("refunds the whole cap of a job Firecrawl gave no id for", async () => {
    const { client, signRefund } = await connect(() =>
      ok("<html>oops</html>", 20_000),
    );

    const result = await client.callTool("crawl", {
      url: "https://example.com",
    });

    expect(result.isError).toBe(true);
    expect(texts(result)[0]).toContain("Firecrawl started no job");
    expect(signed(signRefund)).toEqual([`${BUYER} 60000`]);
  });

  it("holds a crawl's cap until it finishes, then refunds once", async () => {
    const statuses: ProxyResult[] = [
      ok('{"status":"scraping"}', 0),
      { ...ok('{"status":"completed"}', 0), jobCost: 4000 },
      { ...ok('{"status":"completed"}', 0), jobCost: 4000 },
    ];
    const { client, signRefund, calls } = await connect((call) =>
      call.method === "POST"
        ? ok(JSON.stringify({ success: true, id: CRAWL }), 20_000)
        : (statuses.shift() as ProxyResult),
    );

    const started = await client.callTool("crawl", {
      url: "https://example.com",
      limit: 2,
    });
    expect(started.paymentMade).toBe(true);
    expect(signRefund).not.toHaveBeenCalled();
    expect(calls[0]?.body).toMatchObject({
      scrapeOptions: {
        proxy: "basic",
        parsers: [{ type: "pdf", maxPages: 1 }],
      },
    });

    const polls = [];
    for (let i = 0; i < 3; i++) {
      polls.push(texts(await client.callTool("crawl_status", { id: CRAWL })));
    }

    expect(calls[1]).toMatchObject({
      method: "GET",
      path: `/v2/crawl/${CRAWL}`,
      payer: BUYER,
      maxCost: 0,
    });
    expect(signed(signRefund)).toEqual([`${BUYER} 56000`]);
    expect(polls.map((poll) => poll.length)).toEqual([1, 2, 1]);
    expect(polls[1]?.[1]).toBe("Cost 4000 of a 60000 cap; refunded 56000.");
  });

  it("refunds a finished job nobody asked about on the next sweep", async () => {
    const { client, signRefund, calls, sweep } = await connect((call) =>
      call.method === "POST"
        ? ok(JSON.stringify({ success: true, id: CRAWL }), 20_000)
        : { ...ok('{"status":"completed"}', 0), jobCost: 4000 },
    );

    await client.callTool("crawl", { url: "https://example.com" });
    await sweep();
    await sweep();

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /v2/crawl",
      `GET /v2/crawl/${CRAWL}`,
    ]);
    expect(signed(signRefund)).toEqual([`${BUYER} 56000`]);
  });

  it("follows a batch scrape at its own endpoints, not a crawl's", async () => {
    const { client, calls } = await connect((call) =>
      ok(
        call.method === "POST"
          ? JSON.stringify({ success: true, id: CRAWL })
          : '{"status":"cancelled"}',
        20_000,
      ),
    );

    await client.callTool("batch_scrape", { urls: ["https://example.com"] });
    await client.callTool("batch_scrape_status", { id: CRAWL });
    await client.callTool("cancel_batch_scrape", { id: CRAWL });
    const asCrawl = await client.callTool("crawl_status", { id: CRAWL });

    expect(asCrawl.isError).toBe(true);
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /v2/batch/scrape",
      `GET /v2/batch/scrape/${CRAWL}`,
      `DELETE /v2/batch/scrape/${CRAWL}`,
    ]);
  });

  it("does not follow a job it did not start", async () => {
    const { client, calls } = await connect(() => {
      throw new Error("unreachable");
    });

    const result = await client.callTool("crawl_status", { id: CRAWL });

    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});
