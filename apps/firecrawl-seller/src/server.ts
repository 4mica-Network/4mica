import type { PaymentRequirements } from "@4mica/x402";
import {
  McpServer,
  type ToolCallback,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ZodRawShapeCompat } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { SettleResponse } from "@x402/core/types";
import {
  createPaymentWrapper,
  createToolResourceUrl,
  MCP_PAYMENT_RESPONSE_META_KEY,
} from "@x402/mcp";
import { type Billing, payerOf } from "./billing.js";
import { Crawls } from "./crawls.js";
import type { CallProxy } from "./proxy.js";
import { Refunds } from "./refunds.js";
import { type CrawlStatusTool, type PaidTool, TOOLS } from "./tools.js";

interface TextResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

/** Carry a call's cost and crawl id from before settlement to after it. */
const COST_META = "proxy/cost";
const CRAWL_META = "proxy/crawl";

/**
 * Sells Firecrawl through the proxy as MCP tools. A paid tool:
 * 1. charges its cap up front (`@x402/mcp` verifies the payment);
 * 2. calls Firecrawl, and the cap is settled only if that succeeded;
 * 3. refunds what the call did not use; a crawl's refund waits for `crawl_status` to see it finish.
 */
export class FirecrawlSeller {
  private readonly refunds: Refunds;
  private readonly crawls = new Crawls();

  constructor(
    private readonly billing: Billing,
    private readonly proxy: CallProxy,
  ) {
    this.refunds = new Refunds(billing);
  }

  /** A server with every tool on it; stateless, so make one per request. */
  mcpServer(): McpServer {
    const mcp = new McpServer({ name: "firecrawl", version: "0.0.0" });
    for (const tool of TOOLS) {
      if (tool.kind === "paid") this.registerPaidTool(mcp, tool);
      else this.registerCrawlStatus(mcp, tool);
    }
    return mcp;
  }

  retryRefunds(): Promise<void> {
    return this.refunds.retry();
  }

  private registerPaidTool(mcp: McpServer, tool: PaidTool) {
    const cap = this.billing.cap(tool.cap);
    const charged = createPaymentWrapper(this.billing.server, {
      accepts: [cap],
      resource: {
        url: createToolResourceUrl(tool.name),
        description: tool.description,
        mimeType: "application/json",
      },
    })((args, { meta }) => this.callFirecrawl(tool, args, meta));

    const callback = async (
      args: Record<string, unknown>,
      extra: { _meta?: Record<string, unknown> },
    ) => {
      const result = (await charged(args, extra)) as TextResult;
      const buyer = payerOf(extra._meta);
      if (!buyer || !isSettled(result)) return result;
      return tool.startsCrawl
        ? this.holdCrawl(cap, buyer, result)
        : this.refund(tool, cap, buyer, result);
    };
    mcp.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.input },
      // The SDK's callback type cannot be resolved for a shape known only at runtime.
      callback as unknown as ToolCallback<ZodRawShapeCompat>,
    );
  }

  /** Runs once the payment is verified, before the cap is settled. */
  private async callFirecrawl(
    tool: PaidTool,
    args: Record<string, unknown>,
    meta: Record<string, unknown> | undefined,
  ): Promise<TextResult> {
    const payer = payerOf(meta);
    if (!payer) return failure("The payment names no payer.");
    const response = await this.proxy({
      ...tool.request(args),
      payer,
      maxCost: tool.cap,
    });
    if (!response.ok) {
      return failure(`Firecrawl failed (${response.status}): ${response.text}`);
    }
    // Read here, not after settling: a crawl without an id could never be refunded.
    const crawl = tool.startsCrawl ? crawlId(response.text) : undefined;
    if (tool.startsCrawl && !crawl) {
      return failure(`Firecrawl started no crawl: ${response.text}`);
    }
    return {
      content: [text(response.text)],
      _meta: { [COST_META]: response.cost, [CRAWL_META]: crawl },
    };
  }

  /** Pays back what the call did not use of its cap. */
  private async refund(
    tool: PaidTool,
    cap: PaymentRequirements,
    buyer: string,
    result: TextResult,
  ): Promise<TextResult> {
    const cost = Number(result._meta?.[COST_META] ?? tool.cap);
    const used = this.billing.amount(cost);
    result.content.push(text(await this.refunds.pay({ cap, buyer, used })));
    return result;
  }

  /** Keeps a crawl's cap until `crawl_status` sees it finish. */
  private holdCrawl(
    cap: PaymentRequirements,
    buyer: string,
    result: TextResult,
  ): TextResult {
    this.crawls.start(String(result._meta?.[CRAWL_META]), buyer, cap);
    result.content.push(
      text(
        `Charged the ${cap.amount} cap; crawl_status refunds what the crawl leaves unused.`,
      ),
    );
    return result;
  }

  private registerCrawlStatus(mcp: McpServer, tool: CrawlStatusTool) {
    mcp.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.input },
      (args) => this.crawlStatus(tool, args),
    );
  }

  /** A crawl's progress; refunds its unused cap the first time it shows the crawl finished. */
  private async crawlStatus(
    tool: CrawlStatusTool,
    args: { id: string },
  ): Promise<TextResult> {
    const crawl = this.crawls.find(args.id);
    if (!crawl) return failure("Unknown crawl id.");
    const response = await this.proxy({
      ...tool.request(args),
      payer: crawl.buyer,
      maxCost: 0,
    });
    if (!response.ok) {
      return failure(`Firecrawl failed (${response.status}): ${response.text}`);
    }
    const result: TextResult = { content: [text(response.text)] };
    if (response.jobCost !== undefined && this.crawls.claimRefund(crawl)) {
      const used = this.billing.amount(response.jobCost);
      const { cap, buyer } = crawl;
      result.content.push(text(await this.refunds.pay({ cap, buyer, used })));
    }
    return result;
  }
}

const text = (value: string) => ({ type: "text" as const, text: value });

const failure = (message: string): TextResult => ({
  isError: true,
  content: [text(message)],
});

/** Whether the call succeeded and its cap was settled. */
function isSettled(result: TextResult): boolean {
  const settlement = result._meta?.[MCP_PAYMENT_RESPONSE_META_KEY] as
    | SettleResponse
    | undefined;
  return !result.isError && settlement?.success === true;
}

/** The id in Firecrawl's answer to a crawl it started. */
function crawlId(body: string): string | undefined {
  try {
    const { id } = JSON.parse(body) as { id?: unknown };
    return typeof id === "string" && id ? id : undefined;
  } catch {
    return undefined;
  }
}
