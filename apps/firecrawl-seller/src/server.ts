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
import { type Job, Jobs } from "./jobs.js";
import type { CallProxy } from "./proxy.js";
import { Refunds } from "./refunds.js";
import { JOB_INPUT, type JobTool, type PaidTool, TOOLS } from "./tools.js";

interface TextResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

/** Carry the handler's cost and job id out through the payment wrapper. */
const COST_META = "proxy/cost";
const JOB_META = "proxy/job";

/**
 * Sells Firecrawl through the proxy as MCP tools. A paid tool settles its cap before calling
 * Firecrawl and refunds what the call did not use; a job's refund waits until it finishes.
 */
export class FirecrawlSeller {
  private readonly refunds: Refunds;
  private readonly jobs = new Jobs();

  constructor(
    private readonly billing: Billing,
    private readonly proxy: CallProxy,
  ) {
    this.refunds = new Refunds(billing);
  }

  /** Stateless: make one per request. */
  mcpServer(): McpServer {
    const mcp = new McpServer({ name: "firecrawl", version: "0.0.0" });
    for (const tool of TOOLS) {
      if (tool.kind === "paid") this.registerPaidTool(mcp, tool);
      else this.registerJobTool(mcp, tool);
    }
    return mcp;
  }

  /** Refunds finished jobs nobody polled and retries pending refunds. Run it every minute. */
  async sweep(): Promise<void> {
    for (const job of this.jobs.unrefunded()) {
      await this.callJob(job, "GET").catch((error) =>
        console.error("job check failed:", job.id, error),
      );
    }
    await this.refunds.retry();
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
      if (!buyer || !isCharged(result)) return result;
      // Charged up front, so a failed call is refunded in full.
      if (result.isError) return this.refund(cap, buyer, "0", result);
      if (tool.startsJob) return this.holdJob(tool, cap, buyer, result);
      const cost = Number(result._meta?.[COST_META] ?? tool.cap);
      return this.refund(cap, buyer, this.billing.amount(cost), result);
    };
    mcp.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.input },
      // The SDK's callback type cannot be resolved for a shape known only at runtime.
      callback as unknown as ToolCallback<ZodRawShapeCompat>,
    );
  }

  private async callFirecrawl(
    tool: PaidTool,
    args: Record<string, unknown>,
    meta: Record<string, unknown> | undefined,
  ): Promise<TextResult> {
    const payer = payerOf(meta);
    if (!payer) return failure("The payment names no payer.");
    const response = await this.proxy({
      method: tool.method,
      path: tool.path,
      body: args,
      payer,
      maxCost: tool.cap,
    });
    if (!response.ok) {
      return failure(`Firecrawl failed (${response.status}): ${response.text}`);
    }
    // A job without an id can't be followed, so fail the call and refund it.
    const job = tool.startsJob ? jobId(response.text) : undefined;
    if (tool.startsJob && !job) {
      return failure(`Firecrawl started no job: ${response.text}`);
    }
    return {
      content: [text(response.text)],
      _meta: { [COST_META]: response.cost, [JOB_META]: job },
    };
  }

  /** `used` is in the cap's asset units. */
  private async refund(
    cap: PaymentRequirements,
    buyer: string,
    used: string,
    result: TextResult,
  ): Promise<TextResult> {
    result.content.push(text(await this.refunds.pay({ cap, buyer, used })));
    return result;
  }

  private holdJob(
    tool: PaidTool,
    cap: PaymentRequirements,
    buyer: string,
    result: TextResult,
  ): TextResult {
    const id = String(result._meta?.[JOB_META]);
    this.jobs.start({ id, buyer, cap, path: tool.path });
    result.content.push(
      text(
        `Charged the ${cap.amount} cap; what the job leaves unused is refunded once it finishes.`,
      ),
    );
    return result;
  }

  private registerJobTool(mcp: McpServer, tool: JobTool) {
    mcp.registerTool(
      tool.name,
      { description: tool.description, inputSchema: JOB_INPUT },
      ({ id }) => this.followJob(tool, id),
    );
  }

  private async followJob(tool: JobTool, id: string): Promise<TextResult> {
    const job = this.jobs.find(id);
    // A crawl id can't be used on batch scrape's endpoints, or the other way around.
    if (job?.path !== tool.path) return failure("Unknown id.");
    return this.callJob(job, tool.method);
  }

  /** Refunds the job the first time an answer shows it finished. */
  private async callJob(
    job: Job,
    method: JobTool["method"],
  ): Promise<TextResult> {
    const response = await this.proxy({
      method,
      path: `${job.path}/${job.id}`,
      payer: job.buyer,
      maxCost: 0,
    });
    if (!response.ok) {
      return failure(`Firecrawl failed (${response.status}): ${response.text}`);
    }
    const result: TextResult = { content: [text(response.text)] };
    if (response.jobCost !== undefined && this.jobs.claimRefund(job)) {
      const used = this.billing.amount(response.jobCost);
      const { cap, buyer } = job;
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

/** Whether the cap was settled, even if the call then failed. */
function isCharged(result: TextResult): boolean {
  const settlement = result._meta?.[MCP_PAYMENT_RESPONSE_META_KEY] as
    | SettleResponse
    | undefined;
  return settlement?.success === true;
}

function jobId(body: string): string | undefined {
  try {
    const { id } = JSON.parse(body) as { id?: unknown };
    return typeof id === "string" && id ? id : undefined;
  } catch {
    return undefined;
  }
}
