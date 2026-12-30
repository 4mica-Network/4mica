// Sends requests to X's MCP server through our API proxy, which adds the X key.

import type { CallProxy, ProxyResult, ReportCost } from "@4mica/mcp-seller";

const ENDPOINT = "/mcp?read_only=true";
const LISTING = { payer: "x-seller", maxCost: 1 };

export interface RpcMessage {
  result?: unknown;
  error?: { message?: string };
}

export interface RpcReply extends ProxyResult {
  message?: RpcMessage;
}

/** X does not need `initialize` or a session id. */
export class XRpc {
  constructor(
    private readonly proxy: CallProxy,
    readonly reportCost: ReportCost,
  ) {}

  async request(
    method: string,
    params: Record<string, unknown> | undefined,
    { payer, maxCost }: { payer: string; maxCost: number },
  ): Promise<RpcReply> {
    const response = await this.proxy({
      method: "POST",
      path: ENDPOINT,
      body: { jsonrpc: "2.0", id: 1, method, params },
      payer,
      maxCost,
    });
    const message = response.ok ? parseMessage(response.text) : undefined;
    return { ...response, message };
  }

  /** For free methods only. It reports a cost of 0 to the proxy. */
  async list<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const reply = await this.request(method, params, LISTING);
    if (reply.ok) void this.reportCost(reply.invocationId, 0);
    if (!reply.message?.result) {
      throw new Error(`${method} failed (${reply.status}): ${reply.text}`);
    }
    return reply.message.result as T;
  }
}

/** The body can be SSE or plain JSON. SSE can have other events before the response. */
export function parseMessage(body: string): RpcMessage | undefined {
  const payloads = body.trimStart().startsWith("{") ? [body] : sseData(body);
  return payloads
    .map(parseJson)
    .find((message) => message?.result !== undefined || message?.error);
}

function sseData(body: string): string[] {
  return body.split(/\r?\n\r?\n/).map((event) =>
    event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length))
      .join("\n"),
  );
}

function parseJson(text: string): RpcMessage | undefined {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
