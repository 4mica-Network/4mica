import type { McpToolClient } from "@4mica/sdk";
import type { CallToolResult, Client } from "@modelcontextprotocol/client";
import { CliError, failure, usageError } from "../errors.js";
import { printable } from "../ui/output.js";
import { parseMppCredential, parseSignedPayment } from "./net.js";
import { recordPayment } from "./outcome.js";
import { bodyFrom } from "./paying.js";

export const PAYMENT_META = "x402/payment";
export const MPP_CREDENTIAL_META = "org.paymentauth/credential";
const MPP_PAYMENT_REQUIRED_META = "org.paymentauth/payment-required";

const PAYMENT_REQUIRED_CODES = new Set([402, -32042, -32043]);
const REQUEST_TIMEOUT = "REQUEST_TIMEOUT";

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
  const { Client, SdkHttpError, StreamableHTTPClientTransport } = await import(
    "@modelcontextprotocol/client"
  );
  const client = new Client({ name: "4mica-cli", version });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, { requestInit: { headers } }),
    );
  } catch (error) {
    if (!(error instanceof SdkHttpError)) throw error;
    const { status } = error;
    if (status === 401 || status === 403) {
      throw failure(`${url.href} needs authorization (HTTP ${status})`, {
        code: "MCP_UNAUTHORIZED",
        suggestions: [
          'pass its credentials with -H, such as -H "authorization: Bearer <token>"',
        ],
      });
    }
    throw failure(
      `${url.href} did not answer as an MCP server (HTTP ${status})`,
      {
        code: "NOT_MCP_SERVER",
        suggestions: ["check the url is the server's MCP endpoint"],
      },
    );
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
  if (error instanceof CliError || code === undefined) return error;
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
  const required = value as {
    x402Version?: unknown;
    accepts?: unknown;
    challenges?: unknown;
  };
  return (
    ((required?.x402Version === 1 || required?.x402Version === 2) &&
      Array.isArray(required.accepts)) ||
    Array.isArray(required?.challenges)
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
  const asked = result?._meta?.[MPP_PAYMENT_REQUIRED_META];
  if (isPaymentRequest(asked)) return asked;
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

/** A tool's arguments: a JSON object, given as a literal, @file or - for stdin. */
export async function toolArguments(
  given?: string,
): Promise<Record<string, unknown>> {
  const text = await bodyFrom(given);
  if (text === undefined) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw usageError("the tool's arguments are not a JSON object", {
      code: "BAD_ARGUMENTS",
      suggestions: [
        `write them as one, such as -d '{"url":"https://example.com"}'`,
      ],
    });
  }
  return parsed as Record<string, unknown>;
}

interface InputSchema {
  properties?: Record<string, unknown>;
  required?: string[];
}

/** A tool's argument names; optional ones end in `?`. */
export function argumentList(schema: InputSchema): string {
  const required = new Set(schema.required ?? []);
  return Object.keys(schema.properties ?? {})
    .map((name) => (required.has(name) ? name : `${name}?`))
    .join(", ");
}

/** A JSON-RPC payment error comes back as the answer; any other fails the command. */
export async function callUnpaid(
  mcp: Client,
  url: URL,
  name: string,
  toolArgs: Record<string, unknown>,
  timeoutSecs: number,
): Promise<unknown> {
  try {
    return await mcp.callTool(
      { name, arguments: toolArgs },
      { timeout: timeoutSecs * 1000 },
    );
  } catch (error) {
    if (paymentRequestIn(error)) return error;
    throw mcpError(error, url.origin, timeoutSecs, [
      "`4mica fetch --mcp <url>` lists the tools and their arguments",
    ]);
  }
}

/** Replays `first` once, and records a payment before the call that carries it. */
export function replaying(
  mcp: Client,
  first: unknown,
  url: string,
  timeout: number,
): McpToolClient {
  let replay: unknown = first;
  return {
    callTool(params) {
      if (replay !== undefined) {
        const answer = replay;
        replay = undefined;
        return answer instanceof Error
          ? Promise.reject(answer)
          : Promise.resolve(answer);
      }
      const payment = params._meta?.[PAYMENT_META];
      if (payment) recordPayment(parseSignedPayment(payment, url));
      const credential = params._meta?.[MPP_CREDENTIAL_META];
      if (credential) recordPayment(parseMppCredential(credential, url));
      return mcp.callTool(params, { timeout });
    },
  };
}
