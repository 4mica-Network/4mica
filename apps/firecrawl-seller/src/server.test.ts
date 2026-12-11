import { SupportedTokensResponse } from "@4mica/sdk";
import type { Network } from "@4mica/x402";
import { FourMicaEvmScheme, x402ResourceServer } from "@4mica/x402/server";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FacilitatorClient } from "@x402/core/server";
import { createx402MCPClient } from "@x402/mcp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { amountOf, type Billing, RefundRefused, refundFor } from "./billing.js";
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
  const settle = vi.fn(async () => ({
    success: true,
    transaction: "0xabc",
    network: NETWORK,
    payer: BUYER,
  }));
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
  const [perDollar] = await server.buildPaymentRequirements({
    scheme: "4mica-credit",
    network: NETWORK,
    payTo: SELLER,
    price: "$1",
  });
  if (!perDollar) throw new Error("no requirements");

  const refund = vi.fn(async (cap, _buyer: string, used: string) => {
    const amount = refundFor(cap, used);
    return amount ? amount.toString() : undefined;
  });
  const billing: Billing = {
    server,
    amount: (micros) => amountOf(perDollar, micros),
    cap: (micros) => ({ ...perDollar, amount: amountOf(perDollar, micros) }),
    refund,
  };
  const calls: ProxyCall[] = [];
  const seller = new FirecrawlSeller(billing, async (call) => {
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
    settle,
    refund,
    calls,
    retryRefunds: () => seller.retryRefunds(),
  };
}

const texts = (result: { content: unknown[] }) =>
  result.content.map((item) => (item as { text: string }).text);

describe("firecrawl seller", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("charges a scrape's cap and refunds what Firecrawl did not use", async () => {
    const { client, settle, refund, calls } = await connect(() => ({
      ok: true,
      status: 200,
      text: '{"success":true}',
      cost: 2000,
    }));

    const result = await client.callTool("scrape", {
      url: "https://example.com",
    });

    expect(result.paymentMade).toBe(true);
    expect(result.paymentResponse?.success).toBe(true);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(calls[0]).toMatchObject({
      path: "/v2/scrape",
      payer: BUYER,
      maxCost: 10_000,
    });
    expect(refund).toHaveBeenCalledWith(
      expect.objectContaining({ amount: "10000" }),
      BUYER,
      "2000",
    );
    expect(texts(result)).toEqual([
      '{"success":true}',
      "Cost 2000 of a 10000 cap; refunded 8000.",
    ]);
  });

  it("refunds the whole cap of a call a free plan served", async () => {
    const { client, refund } = await connect(() => ({
      ok: true,
      status: 200,
      text: '{"success":true}',
      cost: 0,
    }));

    const result = await client.callTool("scrape", {
      url: "https://example.com",
    });

    expect(refund).toHaveBeenCalledWith(expect.anything(), BUYER, "0");
    expect(texts(result)[1]).toBe("Cost 0 of a 10000 cap; refunded 10000.");
  });

  it("does not charge a call Firecrawl failed", async () => {
    const { client, settle, refund } = await connect(() => ({
      ok: false,
      status: 400,
      text: "bad url",
      cost: 0,
    }));

    const result = await client.callTool("scrape", {
      url: "https://example.com",
    });

    expect(result.isError).toBe(true);
    expect(settle).not.toHaveBeenCalled();
    expect(refund).not.toHaveBeenCalled();
  });

  it("keeps a refused refund and pays it on the next retry", async () => {
    const { client, refund, retryRefunds } = await connect(() => ({
      ok: true,
      status: 200,
      text: '{"success":true}',
      cost: 2000,
    }));
    refund.mockRejectedValueOnce(new RefundRefused("no credit yet"));

    const result = await client.callTool("scrape", {
      url: "https://example.com",
    });
    expect(texts(result)[1]).toBe(
      "Cost 2000 of a 10000 cap; the refund was refused for now and will be retried.",
    );

    await retryRefunds();
    await retryRefunds();
    expect(refund).toHaveBeenCalledTimes(2);
    expect(refund).toHaveBeenLastCalledWith(
      expect.objectContaining({ amount: "10000" }),
      BUYER,
      "2000",
    );
  });

  it("gives up on a refund still refused after a day", async () => {
    const { client, refund, retryRefunds } = await connect(() => ({
      ok: true,
      status: 200,
      text: '{"success":true}',
      cost: 2000,
    }));
    refund.mockRejectedValue(new RefundRefused("no credit"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    await client.callTool("scrape", { url: "https://example.com" });
    await retryRefunds();
    expect(refund).toHaveBeenCalledTimes(2);

    const dayLater = Date.now() + 24 * 60 * 60 * 1000 + 1;
    vi.spyOn(Date, "now").mockReturnValue(dayLater);
    await retryRefunds();
    await retryRefunds();
    expect(refund).toHaveBeenCalledTimes(2);
  });

  it("does not charge a job Firecrawl gave no id for", async () => {
    const { client, settle } = await connect(() => ({
      ok: true,
      status: 200,
      text: "<html>oops</html>",
      cost: 20_000,
    }));

    const result = await client.callTool("crawl", {
      url: "https://example.com",
    });

    expect(result.isError).toBe(true);
    expect(texts(result)[0]).toContain("Firecrawl started no job");
    expect(settle).not.toHaveBeenCalled();
  });

  it("holds a crawl's cap until it finishes, then refunds once", async () => {
    const statuses: ProxyResult[] = [
      { ok: true, status: 200, text: '{"status":"scraping"}', cost: 0 },
      {
        ok: true,
        status: 200,
        text: '{"status":"completed"}',
        cost: 0,
        jobCost: 4000,
      },
      {
        ok: true,
        status: 200,
        text: '{"status":"completed"}',
        cost: 0,
        jobCost: 4000,
      },
    ];
    const { client, refund, calls } = await connect((call) =>
      call.method === "POST"
        ? {
            ok: true,
            status: 200,
            text: JSON.stringify({ success: true, id: CRAWL }),
            cost: 20_000,
          }
        : (statuses.shift() as ProxyResult),
    );

    const started = await client.callTool("crawl", {
      url: "https://example.com",
      limit: 2,
    });
    expect(started.paymentMade).toBe(true);
    expect(refund).not.toHaveBeenCalled();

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
    expect(refund).toHaveBeenCalledTimes(1);
    expect(refund).toHaveBeenCalledWith(
      expect.objectContaining({ amount: "20000" }),
      BUYER,
      "4000",
    );
    expect(polls.map((poll) => poll.length)).toEqual([1, 2, 1]);
    expect(polls[1]?.[1]).toBe("Cost 4000 of a 20000 cap; refunded 16000.");
  });

  it("follows a batch scrape at its own endpoints, not a crawl's", async () => {
    const { client, calls } = await connect((call) => ({
      ok: true,
      status: 200,
      text:
        call.method === "POST"
          ? JSON.stringify({ success: true, id: CRAWL })
          : '{"status":"cancelled"}',
      cost: 20_000,
    }));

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
