import type { PaymentTransport } from "@/facade/protocols/types";
import {
  challengeFromObject,
  MPP_CREDENTIAL_META,
  MPP_PAYMENT_REQUIRED_META,
  MPP_RECEIPT_META,
  type MppChallenge,
} from "@/mpp";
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

const PAYMENT_REQUIRED_CODES = new Set([402, -32042, -32043]);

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

const MPP_REFUSED = /^MCP error -3204[23]: /;

function mppRequired(data: unknown) {
  if (!isRecord(data) || !Array.isArray(data.challenges)) return undefined;
  return {
    challenges: data.challenges.flatMap((raw): MppChallenge[] => {
      const challenge = challengeFromObject(raw);
      return challenge ? [challenge] : [];
    }),
    problem: isRecord(data.problem) ? data.problem : undefined,
  };
}

export const mppMcpTransport: PaymentTransport<McpToolCall, McpAnswer> = {
  async required(answer) {
    if ("error" in answer) {
      return mppRequired(answer.error.data) ?? { challenges: [] };
    }
    const asked = mppRequired(answer._meta?.[MPP_PAYMENT_REQUIRED_META]);
    if (asked || !answer.isError) return asked;
    const [first] = answer.content;
    const text = isRecord(first) ? first.text : undefined;
    return typeof text === "string" && MPP_REFUSED.test(text)
      ? { challenges: [], problem: { detail: text } }
      : undefined;
  },

  attach: (call, payment) => ({
    ...call,
    _meta: { ...call._meta, [MPP_CREDENTIAL_META]: payment },
  }),

  report: (answer) =>
    "error" in answer ? undefined : answer._meta?.[MPP_RECEIPT_META],

  delivered: (answer) => !("error" in answer) && !answer.isError,
};
