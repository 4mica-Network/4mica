// Everything the seller needs from X: list tools and resources, call a tool, and get the cost of the call.

import type {
  ListResourcesResult,
  ReadResourceResult,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { Cached } from "./cached.js";
import type { ToolCatalog } from "./catalog.js";
import { costOf } from "./pricing.js";
import type { RpcReply, XRpc } from "./rpc.js";
import { failure, type ToolResult } from "./tool-result.js";

const RESOURCE_TTL_MS = 5 * 60_000;

export interface ToolCall {
  tool: Tool;
  args: Record<string, unknown>;
  buyer: string;
  /** In micro-USD. */
  cap: number;
}

export class XMcp {
  private readonly resourceList: Cached<ListResourcesResult>;
  private readonly resources = new Map<string, Cached<ReadResourceResult>>();

  constructor(
    private readonly rpc: XRpc,
    private readonly catalog: ToolCatalog,
  ) {
    this.resourceList = new Cached("X's resources", RESOURCE_TTL_MS, () =>
      rpc.list("resources/list"),
    );
  }

  listTools(): Promise<Tool[]> {
    return this.catalog.available();
  }

  findTool(name: string): Promise<Tool | undefined> {
    return this.catalog.find(name);
  }

  listResources(): Promise<ListResourcesResult> {
    return this.resourceList.get();
  }

  async readResource(uri: string): Promise<ReadResourceResult | undefined> {
    const { resources } = await this.listResources();
    if (!resources.some((resource) => resource.uri === uri)) return undefined;

    let resource = this.resources.get(uri);
    if (!resource) {
      resource = new Cached(uri, RESOURCE_TTL_MS, () =>
        this.rpc.list("resources/read", { uri }),
      );
      this.resources.set(uri, resource);
    }
    return resource.get();
  }

  async callTool({
    tool,
    args,
    buyer,
    cap,
  }: ToolCall): Promise<{ result: ToolResult; cost: number }> {
    const reply = await this.rpc.request(
      "tools/call",
      { name: tool.name, arguments: args },
      { payer: buyer, maxCost: cap },
    );
    const result = resultOf(reply);
    if (!reply.ok) return { result, cost: 0 };

    const cost = costOf(tool.name, result) ?? cap;
    if (cost > cap) {
      console.warn(`${tool.name} cost ${cost}, over its ${cap} cap:`, args);
    }
    void this.rpc.reportCost(reply.invocationId, cost);
    return { result, cost };
  }
}

function resultOf({ ok, status, text, message }: RpcReply): ToolResult {
  if (!ok) return failure(`The call failed (${status}): ${text}`);
  if (message?.result) return message.result as ToolResult;
  return failure(message?.error?.message ?? "X gave no answer");
}
