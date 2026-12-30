import {
  type Answer,
  BUYER,
  connectBuyer,
  signed,
} from "@4mica/mcp-seller/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolCatalog } from "./catalog.js";
import { XRpc } from "./rpc.js";
import { CHARGE_META, XSeller } from "./server.js";
import { XMcp } from "./x-mcp.js";

const USER_CARD = "ui://x/user-card";
const LOOKUP = {
  name: "get_users_by_username",
  description: "Look a user up.",
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: "object",
    properties: { username: { type: "string", pattern: "^[A-Za-z0-9_]+$" } },
    required: ["username"],
  },
  _meta: { ui: { resourceUri: USER_CARD } },
};
const BALANCE = {
  name: "get_usage_credits",
  inputSchema: { type: "object", properties: {} },
};
const ME = {
  name: "get_users_me",
  inputSchema: { type: "object", properties: {} },
};
const SPEC = {
  paths: {
    "/2/users/by/username/{username}": {
      get: {
        operationId: "getUsersByUsername",
        security: [{ OAuth2UserToken: ["users.read"] }, { BearerToken: [] }],
      },
    },
    "/2/users/me": {
      get: {
        operationId: "getUsersMe",
        security: [{ OAuth2UserToken: ["users.read"] }, { UserToken: [] }],
      },
    },
  },
};
const USER = JSON.stringify({ data: { id: "1", username: "a" } });

const sse = (message: object): Answer => ({
  ok: true,
  status: 200,
  // The proxy returns the full cap here, because X reports no cost.
  cost: 30_000,
  text: `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, ...message })}\n\n`,
});

const found = sse({
  result: {
    content: [{ type: "text", text: USER }],
    isError: false,
    _meta: LOOKUP._meta,
  },
});

async function connect(answerCall: () => Answer = () => found) {
  const reportCost = vi.fn(async (_id: string, _cost: number) => {});
  const harness = await connectBuyer(
    ({ body }) => {
      const { method, params } = body as {
        method: string;
        params?: { uri: string };
      };
      switch (method) {
        case "tools/list":
          return sse({ result: { tools: [LOOKUP, BALANCE, ME] } });
        case "resources/list":
          return sse({
            result: { resources: [{ uri: USER_CARD, name: "User" }] },
          });
        case "resources/read":
          return sse({
            result: { contents: [{ uri: params?.uri, text: "<html>" }] },
          });
        default:
          return answerCall();
      }
    },
    (billing, proxy) => {
      const rpc = new XRpc(proxy, reportCost);
      const catalog = new ToolCatalog(rpc, async () => SPEC);
      return new XSeller(billing, new XMcp(rpc, catalog));
    },
  );
  const charges: unknown[] = [];
  harness.client.onAfterPayment(async ({ result }) => {
    charges.push(result._meta?.[CHARGE_META]);
  });
  const lookUp = () =>
    harness.client.callTool(LOOKUP.name, { username: "XDevelopers" });
  const toolCalls = () =>
    harness.calls.filter(
      ({ body }) => (body as { method: string }).method === "tools/call",
    );
  return { ...harness, reportCost, charges, lookUp, toolCalls };
}

describe("x seller", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists X's tools as they are, without our balance and those that need a signed-in user", async () => {
    const { client, calls, reportCost } = await connect();

    expect((await client.listTools()).tools).toEqual([LOOKUP]);
    await client.listTools();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/mcp?read_only=true",
      maxCost: 1,
    });
    expect(reportCost.mock.calls).toEqual([["call-1", 0]]);
  });

  it("refuses hidden and unknown tools before any payment", async () => {
    const { client, settle, toolCalls } = await connect();

    for (const name of [BALANCE.name, ME.name, "nope"]) {
      await expect(client.callTool(name, {})).rejects.toThrow(
        `Unknown tool: ${name}`,
      );
    }

    expect(settle).not.toHaveBeenCalled();
    expect(toolCalls()).toEqual([]);
  });

  it("settles the cap, passes the call and X's result through, then refunds and reports the cost", async () => {
    const { lookUp, steps, toolCalls, signRefund, reportCost, charges } =
      await connect();

    const result = await lookUp();

    expect(result.paymentMade).toBe(true);
    expect(steps.slice(-2)).toEqual(["settle", "POST /mcp?read_only=true"]);
    // The payment must not be sent to X.
    expect(toolCalls()).toEqual([
      expect.objectContaining({
        payer: BUYER,
        maxCost: 30_000,
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: LOOKUP.name,
            arguments: { username: "XDevelopers" },
          },
        },
      }),
    ]);
    expect(result.content).toEqual([{ type: "text", text: USER }]);
    expect(signed(signRefund)).toEqual([`${BUYER} 20000`]);
    expect(charges).toEqual([
      { cap: "30000", cost: "10000", refund: "20000", status: "settled" },
    ]);
    expect(reportCost).toHaveBeenLastCalledWith(expect.any(String), 10_000);
  });

  it.each<[string, Answer]>([
    [
      "a tool error",
      sse({
        result: { isError: true, content: [{ type: "text", text: "no" }] },
      }),
    ],
    ["a JSON-RPC error", sse({ error: { code: -32602, message: "no" } })],
  ])("refunds the whole cap and reports no cost for %s", async (_case, answer) => {
    const { lookUp, signRefund, reportCost } = await connect(() => answer);

    const result = await lookUp();

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: "no" }]);
    expect(signed(signRefund)).toEqual([`${BUYER} 30000`]);
    expect(reportCost).toHaveBeenLastCalledWith(expect.any(String), 0);
  });

  it("refunds a call X never answered, leaving its cost to the proxy", async () => {
    const { lookUp, signRefund, reportCost } = await connect(() => ({
      ok: false,
      status: 429,
      text: "slow down",
    }));

    const result = await lookUp();

    expect(result.isError).toBe(true);
    expect(signed(signRefund)).toEqual([`${BUYER} 30000`]);
    // The one report is for `tools/list`.
    expect(reportCost).toHaveBeenCalledTimes(1);
  });

  it("reports what X charged when it is over the cap, with nothing to refund", async () => {
    const many = JSON.stringify({ data: Array(4).fill({ username: "a" }) });
    const { lookUp, signRefund, reportCost } = await connect(() =>
      sse({ result: { content: [{ type: "text", text: many }] } }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await lookUp();

    expect(signRefund).not.toHaveBeenCalled();
    expect(reportCost).toHaveBeenLastCalledWith(expect.any(String), 40_000);
    expect(warn).toHaveBeenCalled();
  });

  it("serves only the resources X lists", async () => {
    const { client } = await connect();

    expect(await client.readResource({ uri: USER_CARD })).toEqual({
      contents: [{ uri: USER_CARD, text: "<html>" }],
    });
    await expect(client.readResource({ uri: "ui://x/other" })).rejects.toThrow(
      "Unknown resource",
    );
  });
});
