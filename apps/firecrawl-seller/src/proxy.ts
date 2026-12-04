import { randomUUID } from "node:crypto";

export interface ProxyCall {
  method: "GET" | "POST" | "DELETE";
  path: string;
  body?: unknown;
  /** The buyer, for the proxy's per-payer limits. */
  payer: string;
  /** The most this call may cost, in micro-USD. */
  maxCost: number;
}

export interface ProxyResult {
  ok: boolean;
  status: number;
  text: string;
  /** What this call cost, in micro-USD. Absent when it never reached Firecrawl. */
  cost?: number;
  /** A job's final cost in micro-USD, once the proxy has settled it. */
  jobCost?: number;
}

export function proxyClient(baseUrl: string, token: string) {
  return async function call({
    method,
    path,
    body,
    payer,
    maxCost,
  }: ProxyCall): Promise<ProxyResult> {
    const response = await fetch(`${baseUrl}/firecrawl${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-invocation-id": randomUUID(),
        "x-payer": payer,
        "x-max-cost": String(maxCost),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // The proxy gives Firecrawl 330 s.
      signal: AbortSignal.timeout(340_000),
    });
    return {
      ok: response.ok,
      status: response.status,
      text: await response.text(),
      cost: numberHeader(response.headers.get("x-proxy-cost")),
      jobCost: numberHeader(response.headers.get("x-proxy-job-cost")),
    };
  };
}

export type CallProxy = ReturnType<typeof proxyClient>;

/** A whole number of micro-USD; `undefined` when the header is missing or malformed. */
function numberHeader(value: string | null): number | undefined {
  const micros = Number(value?.trim() || Number.NaN);
  return Number.isSafeInteger(micros) && micros >= 0 ? micros : undefined;
}
