import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { failure, usageError } from "../errors.js";
import { printable } from "../ui/output.js";

export const PAYMENT_META = "x402/payment";

const PAYMENT_REQUIRED_CODES = new Set([402, -32042]);
const REQUEST_TIMEOUT = -32001;

export function mcpUrl(url: string): URL {
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
    throw usageError(`"${url}" is not an http(s) url`, { code: "BAD_URL" });
  }
  return new URL(url);
}

/** Imports the MCP SDK on first use, so other commands do not load it. */
export async function connectMcp(
  url: URL,
  headers: Headers,
  version: string,
): Promise<Client> {
  const [{ Client }, { StreamableHTTPClientTransport, StreamableHTTPError }] =
    await Promise.all([
      import("@modelcontextprotocol/sdk/client/index.js"),
      import("@modelcontextprotocol/sdk/client/streamableHttp.js"),
    ]);
  const client = new Client({ name: "4mica-cli", version });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, { requestInit: { headers } }),
    );
  } catch (error) {
    if (!(error instanceof StreamableHTTPError)) throw error;
    if (error.code === 401 || error.code === 403) {
      throw failure(`${url.href} needs authorization (HTTP ${error.code})`, {
        code: "MCP_UNAUTHORIZED",
        suggestions: [
          'pass its credentials with -H, such as -H "authorization: Bearer <token>"',
        ],
      });
    }
    const status = error.code && error.code > 0 ? ` (HTTP ${error.code})` : "";
    throw failure(`${url.href} did not answer as an MCP server${status}`, {
      code: "NOT_MCP_SERVER",
      suggestions: ["check the url is the server's MCP endpoint"],
    });
  }
  return client;
}

export function mcpError(
  error: unknown,
  origin: string,
  timeoutSecs: number,
  suggestions: string[] = [],
): unknown {
  const code = (error as { code?: unknown }).code;
  if (typeof code !== "number") return error;
  if (code === REQUEST_TIMEOUT) {
    return failure(`no response from ${origin} within ${timeoutSecs}s`, {
      code: "TIMEOUT",
      retryable: true,
      suggestions: [
        "try again, or allow longer with --request-timeout <seconds>",
      ],
    });
  }
  return failure(
    `the MCP server answered with an error: ${printable((error as Error).message)}`,
    { code: "MCP_ERROR", suggestions },
  );
}

const isPaymentRequest = (value: unknown): boolean => {
  const required = value as { x402Version?: unknown; accepts?: unknown };
  return (
    (required?.x402Version === 1 || required?.x402Version === 2) &&
    Array.isArray(required.accepts)
  );
};

/** Mirrors the SDK's MCP transport, which would load the SDK. */
export function paymentRequestIn(answer: unknown): unknown {
  const error = answer as { code?: unknown; data?: unknown };
  if (
    PAYMENT_REQUIRED_CODES.has(error?.code as number) &&
    isPaymentRequest(error.data)
  ) {
    return error.data;
  }
  const result = answer as Partial<CallToolResult>;
  if (!result?.isError) return undefined;
  if (isPaymentRequest(result.structuredContent)) {
    return result.structuredContent;
  }
  const [first] = result.content ?? [];
  if (first?.type !== "text") return undefined;
  try {
    const parsed: unknown = JSON.parse(first.text);
    return isPaymentRequest(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}
