import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpToolCall, McpToolClient } from "@4mica/sdk";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { paymentRequestIn } from "../core/mcp.js";
import { withSession } from "../core/session.js";
import { runCommand } from "../test/run.js";
import { pinJson } from "../test/shape.js";
import Fetch from "./fetch.js";

const SELLER = "0x00000000000000000000000000000000000005e1";
const required = {
  x402Version: 2,
  resource: { url: "mcp://tool/scrape" },
  accepts: [
    { scheme: "exact", network: "eip155:8453", amount: "1", payTo: "0xA" },
    {
      scheme: "4mica-credit",
      network: "eip155:84532",
      asset: "0xToken",
      amount: "10000",
      payTo: SELLER,
    },
  ],
};
const envelope = {
  x402Version: 2,
  accepted: required.accepts[1],
  payload: { signature: "0xsig" },
};
const record = {
  protocol: "x402",
  network: "eip155:84532",
  asset: { symbol: "USDC", address: "0xToken", decimals: 6 },
  amount: "0.01",
  amountRaw: 10_000n,
  payTo: SELLER,
};
let payable: boolean;
const records = new WeakMap<object, typeof record>();

/** Stands in for the SDK's `callTool`. */
const client = {
  callTool: vi.fn(async (mcp: McpToolClient, call: McpToolCall) => {
    const unpaid = await mcp.callTool(call).catch((error: unknown) => error);
    if (!payable || !paymentRequestIn(unpaid)) {
      if (unpaid instanceof Error) throw unpaid;
      return unpaid;
    }
    const paid = (await mcp.callTool({
      ...call,
      _meta: { "x402/payment": envelope },
    })) as CallToolResult;
    const report = paid._meta?.["x402/payment-response"] as
      | { success?: boolean }
      | undefined;
    if (report?.success) records.set(paid, record);
    return paid;
  }),
  paymentFor: (answer: object) => records.get(answer),
};

vi.mock("../core/session.js", () => ({
  withSession: vi.fn((_settings, use) => use(client)),
}));

const text = (value: string) => ({ type: "text" as const, text: value });
const challenge = (): CallToolResult => ({
  isError: true,
  structuredContent: required,
  content: [text(JSON.stringify(required))],
});
const settled = { "x402/payment-response": { success: true } };

type Seller = (
  name: string,
  args: Record<string, unknown>,
  payment: unknown,
) => CallToolResult | Promise<CallToolResult>;

const usual: Seller = (name, args, payment) => {
  if (name === "echo") return { content: [text(String(args.say))] };
  if (name !== "scrape") throw new McpError(-32602, `no tool ${name}`);
  return payment
    ? { content: [text("# Example Domain")], _meta: settled }
    : challenge();
};

interface Mcp {
  url: string;
  requests: number;
  calls: { name: string; args: unknown; payment: unknown }[];
  close: () => Promise<void>;
}

let seller: Seller;
let mcp: Mcp;

async function mcpServer(): Promise<Mcp> {
  const state: Mcp = {
    url: "",
    requests: 0,
    calls: [],
    close: async () => {},
  };
  const http = createServer(async (req, res) => {
    state.requests++;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length
      ? JSON.parse(Buffer.concat(chunks).toString())
      : undefined;
    const server = new Server(
      { name: "seller", version: "0.0.0" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "scrape",
          description: "Scrape one page as markdown.\nCosts up to 0.01 USDC.",
          inputSchema: {
            type: "object" as const,
            properties: { url: { type: "string" }, formats: {} },
            required: ["url"],
          },
        },
        {
          name: "echo",
          inputSchema: { type: "object" as const, properties: { say: {} } },
        },
      ],
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args = {}, _meta } = request.params;
      const payment = _meta?.["x402/payment"];
      state.calls.push({ name, args, payment });
      return seller(name, args, payment);
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const { port } = http.address() as AddressInfo;
  state.url = `http://127.0.0.1:${port}/mcp`;
  state.close = () =>
    new Promise((resolve) => {
      http.closeAllConnections();
      http.close(() => resolve());
    });
  return state;
}

beforeEach(async () => {
  process.exitCode = undefined;
  seller = usual;
  mcp = await mcpServer();
  payable = true;
});
afterEach(async () => {
  await mcp.close();
  vi.clearAllMocks();
});

/** A server that answers every request with `status` and no MCP. */
async function plainServer(status: number) {
  const http = createServer((_req, res) => res.writeHead(status).end());
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const { port } = http.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise<void>((resolve) => http.close(() => resolve())),
  };
}

describe("connecting", () => {
  it.each([
    [404, "NOT_MCP_SERVER", "did not answer as an MCP server (HTTP 404)"],
    [401, "MCP_UNAUTHORIZED", "needs authorization (HTTP 401)"],
    [403, "MCP_UNAUTHORIZED", "needs authorization (HTTP 403)"],
  ])("explains an HTTP %i", async (status, code, message) => {
    const server = await plainServer(status);
    try {
      for (const run of [
        () => runCommand(Fetch, ["--mcp", server.url]),
        () => runCommand(Fetch, ["--mcp", server.url, "echo"]),
      ]) {
        const { error } = await run();
        expect(error).toMatchObject({
          code,
          message: expect.stringContaining(message),
          oclif: { exit: 1 },
        });
      }
    } finally {
      await server.close();
    }
  });
});

const scrape = () => [
  "--mcp",
  mcp.url,
  "scrape",
  "-d",
  '{"url":"https://example.com"}',
  "--json",
];

describe("fetch --mcp without a tool", () => {
  it("lists each tool with its arguments, optional ones marked", async () => {
    const { json } = await runCommand(Fetch, ["--mcp", mcp.url, "--json"]);
    pinJson("fetch --mcp", json);
    expect(json).toMatchObject({
      tools: [
        { name: "scrape", description: expect.stringContaining("Scrape") },
        { name: "echo", description: null },
      ],
    });

    const plain = await runCommand(Fetch, ["--mcp", mcp.url]);
    expect(plain.stdout).toMatch(/scrape\s+url, formats\?\s+Scrape one page/);
    expect(plain.stdout).not.toContain("Costs up to");
  });
});

describe("fetch --mcp <tool>", () => {
  it("needs no wallet or core for a tool that charges nothing", async () => {
    const { stdout } = await runCommand(Fetch, [
      "--mcp",
      mcp.url,
      "echo",
      "-d",
      '{"say":"hello"}',
    ]);
    expect(stdout.trim()).toBe("hello");
    expect(withSession).not.toHaveBeenCalled();

    const result = await runCommand(Fetch, [
      "--mcp",
      mcp.url,
      "echo",
      "-d",
      '{"say":"hello"}',
      "--json",
    ]);
    pinJson("fetch --mcp <tool>", result.json);
    expect(result.json).toEqual({
      isError: false,
      content: [text("hello")],
      structuredContent: null,
      payment: null,
    });
  });

  it("pays within the limits and calls again with the payment in _meta", async () => {
    const { json, stderr } = await runCommand(Fetch, [
      ...scrape(),
      "--max",
      "0.05 USDC",
      "--pay-to",
      SELLER,
    ]);
    expect(withSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Function),
      { spend: { perPayment: ["0.05 USDC"], payTo: [SELLER] } },
    );
    expect(client.callTool).toHaveBeenCalledWith(expect.anything(), {
      name: "scrape",
      arguments: { url: "https://example.com" },
    });
    expect(mcp.calls).toEqual([
      {
        name: "scrape",
        args: { url: "https://example.com" },
        payment: undefined,
      },
      {
        name: "scrape",
        args: { url: "https://example.com" },
        payment: envelope,
      },
    ]);
    pinJson("fetch --mcp <tool>", json, "paid");
    expect(json).toMatchObject({
      isError: false,
      content: [text("# Example Domain")],
      payment: {
        amount: "0.01",
        amountRaw: "10000",
        payTo: SELLER,
        settled: true,
      },
    });
    expect(stderr).toContain(`paid 0.01 USDC to ${SELLER}`);
  });

  it("pays a tool that asks with a JSON-RPC error", async () => {
    seller = (name, args, payment) => {
      if (!payment) throw new McpError(-32042, "payment required", required);
      return usual(name, args, payment);
    };
    const { json } = await runCommand(Fetch, scrape());
    expect(mcp.calls).toHaveLength(2);
    expect(json).toMatchObject({ payment: { settled: true } });
  });

  it("reports a payment the seller did not confirm: it may redeem it", async () => {
    seller = (_name, _args, payment) =>
      payment ? { content: [text("# Example Domain")] } : challenge();
    const { json, stderr } = await runCommand(Fetch, scrape());
    expect(json).toMatchObject({
      payment: { settled: false, payTo: SELLER, amountRaw: "10000" },
    });
    expect(stderr).toContain("may still redeem it");
  });

  it("does not say try again when the paid call fails", async () => {
    seller = (_name, _args, payment) => {
      if (payment) throw new McpError(-32603, "seller crashed");
      return challenge();
    };
    const { json } = await runCommand(Fetch, scrape());
    const { error } = json as {
      error: { code: string; message: string; suggestions: string[] };
    };
    expect(error.code).toBe("OUTCOME_UNKNOWN");
    expect(error.suggestions.join(" ")).not.toMatch(/try again/);
  });

  it("pays nothing when the offer is on another network", async () => {
    payable = false;
    const { json, stderr } = await runCommand(Fetch, scrape());
    expect(mcp.calls).toHaveLength(1);
    expect(json).toMatchObject({ isError: true, payment: null });
    expect(stderr).toContain("not on base-sepolia; nothing was paid");
    expect(process.exitCode).toBe(1);
  });

  it("exits 1 when the tool answers with an error", async () => {
    seller = () => ({ isError: true, content: [text("bad url")] });
    const { json } = await runCommand(Fetch, scrape());
    expect(json).toMatchObject({ isError: true, content: [text("bad url")] });
    expect(withSession).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it("fails on a tool the server does not have", async () => {
    const { error } = await runCommand(Fetch, ["--mcp", mcp.url, "nope"]);
    expect(error).toMatchObject({
      code: "MCP_ERROR",
      message: expect.stringContaining("no tool nope"),
    });
  });

  it("times out an unpaid call as safe to retry", async () => {
    seller = () =>
      new Promise((resolve) => setTimeout(() => resolve(challenge()), 1500));
    const { json } = await runCommand(Fetch, [
      ...scrape(),
      "--request-timeout",
      "1",
    ]);
    expect(json).toMatchObject({
      error: {
        code: "TIMEOUT",
        message: expect.stringContaining("within 1s"),
        retryable: true,
      },
    });
    expect(withSession).not.toHaveBeenCalled();
  });

  it("refuses arguments that are not a JSON object before anything is sent", async () => {
    for (const given of ["{not json", "[1]", '"text"']) {
      const { error } = await runCommand(Fetch, [
        "--mcp",
        mcp.url,
        "scrape",
        "-d",
        given,
      ]);
      expect(error).toMatchObject({
        code: "BAD_ARGUMENTS",
        oclif: { exit: 2 },
      });
    }
    expect(mcp.requests).toBe(0);
  });

  it("needs --max or --yes before anything is sent where it may be real funds", async () => {
    const { error } = await runCommand(Fetch, [
      "--mcp",
      mcp.url,
      "scrape",
      "--network",
      "base",
    ]);
    expect(error).toMatchObject({ code: "MAX_REQUIRED", oclif: { exit: 2 } });
    expect(mcp.requests).toBe(0);
  });

  it("writes the tool's text to --output", async () => {
    const dir = await mkdtemp(join(tmpdir(), "4mica-fetch-mcp-"));
    const out = join(dir, "page.md");
    const { json } = await runCommand(Fetch, [...scrape(), "-o", out]);
    expect(await readFile(out, "utf8")).toBe("# Example Domain\n");
    expect(json).toMatchObject({ output: out, payment: { settled: true } });
  });

  describe("--dry-run", () => {
    it("shows what the tool charges in 4mica credit, without a wallet", async () => {
      const { json } = await runCommand(Fetch, [...scrape(), "--dry-run"]);
      pinJson("fetch --mcp <tool>", json, "dry run");
      expect(json).toEqual({
        dryRun: true,
        offers: [
          {
            network: "eip155:84532",
            asset: "0xToken",
            amountRaw: "10000",
            payTo: SELLER,
          },
        ],
      });
      expect(mcp.calls).toHaveLength(1);
      expect(withSession).not.toHaveBeenCalled();
    });

    it("keeps the answer of a tool that charges nothing", async () => {
      const { stdout, stderr } = await runCommand(Fetch, [
        "--mcp",
        mcp.url,
        "echo",
        "-d",
        '{"say":"hello"}',
        "-n",
      ]);
      expect(stdout.trim()).toBe("hello");
      expect(stderr).toContain("did not ask for payment");
    });
  });
});

describe("fetch arguments", () => {
  it.each([
    [["https://seller.example/mcp", "scrape"], "UNEXPECTED_ARGUMENT"],
    [["--mcp", "https://seller.example/mcp", "-d", "{}"], "TOOL_REQUIRED"],
    [["--mcp", "https://seller.example/mcp", "--dry-run"], "TOOL_REQUIRED"],
    [
      ["--mcp", "https://seller.example/mcp", "scrape", "-X", "POST"],
      "METHOD_NOT_ALLOWED",
    ],
  ])("%j exits 2 with %s before anything is sent", async (argv, code) => {
    const { error } = await runCommand(Fetch, argv);
    expect(error).toMatchObject({ code, oclif: { exit: 2 } });
    expect(mcp.requests).toBe(0);
  });
});
