// The MCP server that buyers connect to. It takes the payment for each tool call and refunds the unused part.

import { type Billing, isCharged, payerOf, Refunds } from "@4mica/mcp-seller";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { createPaymentWrapper, createToolResourceUrl } from "@x402/mcp";
import { capFor } from "./pricing.js";
import { failure, type ToolResult } from "./tool-result.js";
import type { XMcp } from "./x-mcp.js";

export const CHARGE_META = "4mica/charge";

const INSTRUCTIONS =
  "This connection is read-only: it cannot post, send messages, or create, change or delete anything. Each call is paid for over x402, by the number of results asked for; what it does not use is refunded.";

type Meta = Record<string, unknown> | undefined;

export class XSeller {
  private readonly refunds: Refunds;

  constructor(
    private readonly billing: Billing,
    private readonly x: XMcp,
  ) {
    this.refunds = new Refunds(billing);
  }

  mcpServer(): McpServer {
    const mcp = new McpServer(
      { name: "x", version: "0.0.0" },
      {
        capabilities: {
          tools: {},
          resources: {},
          extensions: { "io.modelcontextprotocol/ui": {} },
        },
        instructions: INSTRUCTIONS,
      },
    );
    // `registerTool` needs a zod schema for each tool. X sends JSON schemas, so set the handlers directly.
    mcp.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: await this.x.listTools(),
    }));
    mcp.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const tool = await this.x.findTool(params.name);
      if (!tool) throw invalidParams(`Unknown tool: ${params.name}`);
      return this.sell(tool, params.arguments ?? {}, params._meta);
    });
    mcp.server.setRequestHandler(ListResourcesRequestSchema, () =>
      this.x.listResources(),
    );
    mcp.server.setRequestHandler(
      ReadResourceRequestSchema,
      async ({ params }) => {
        const resource = await this.x.readResource(params.uri);
        if (!resource) throw invalidParams(`Unknown resource: ${params.uri}`);
        return resource;
      },
    );
    return mcp;
  }

  retryRefunds(): Promise<void> {
    return this.refunds.retry();
  }

  private async sell(
    tool: Tool,
    args: Record<string, unknown>,
    meta: Meta,
  ): Promise<ToolResult> {
    const buyer = payerOf(meta);
    const capMicros = capFor(tool, args);
    const cap = this.billing.cap(capMicros);
    let cost = 0;

    const callWhenPaid = createPaymentWrapper(this.billing.server, {
      accepts: [cap],
      resource: {
        url: createToolResourceUrl(tool.name),
        description: tool.description ?? tool.name,
        mimeType: "application/json",
      },
    })(async () => {
      if (!buyer) return failure("The payment names no payer.");
      const call = await this.x.callTool({ tool, args, buyer, cap: capMicros });
      cost = call.cost;
      return call.result;
    });

    const result = (await callWhenPaid(args, { _meta: meta })) as ToolResult;
    if (!buyer || !isCharged(result)) return result;

    const used = this.billing.amount(cost);
    const charge = await this.refunds.pay({ cap, buyer, used });
    return { ...result, _meta: { ...result._meta, [CHARGE_META]: charge } };
  }
}

const invalidParams = (message: string) =>
  new McpError(ErrorCode.InvalidParams, message);
