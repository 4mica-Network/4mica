import type { PaymentTransport } from "@/facade/protocols/types";
import { isRecord } from "@/serde";

/** The tool to call and its arguments. */
export interface McpToolCall {
  name: string;
  arguments?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

export interface McpToolResult {
  content: unknown[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

/** An MCP client that can call tools, such as the MCP SDK's `Client`. */
export interface McpToolClient {
  callTool(params: McpToolCall): Promise<unknown>;
}

/** A JSON-RPC payment error, kept as an answer instead of thrown. */
export interface McpPaymentError {
  error: Error & { code: number; data: unknown };
}

export type McpAnswer = McpToolResult | McpPaymentError;

const PAYMENT_REQUIRED_CODES = new Set([402, -32042]);

export const asksPayment = (
  error: unknown,
): error is McpPaymentError["error"] =>
  error instanceof Error &&
  PAYMENT_REQUIRED_CODES.has((error as { code?: unknown }).code as number);

const isPaymentRequest = (value: unknown): boolean =>
  isRecord(value) &&
  (value.x402Version === 1 || value.x402Version === 2) &&
  Array.isArray(value.accepts);

/** Carries x402 payments over MCP tool calls, following the `@x402/mcp` spec. */
export const mcpTransport: PaymentTransport<McpToolCall, McpAnswer> = {
  async required(answer) {
    if ("error" in answer) return answer.error.data;
    if (!answer.isError) return undefined;
    if (isPaymentRequest(answer.structuredContent)) {
      return answer.structuredContent;
    }
    const [first] = answer.content;
    if (!isRecord(first) || typeof first.text !== "string") return undefined;
    try {
      const parsed: unknown = JSON.parse(first.text);
      return isPaymentRequest(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  },

  attach: (call, payment) => ({
    ...call,
    _meta: { ...call._meta, "x402/payment": payment },
  }),

  report: (answer) =>
    "error" in answer ? undefined : answer._meta?.["x402/payment-response"],

  delivered: (answer) => !("error" in answer) && !answer.isError,
};
