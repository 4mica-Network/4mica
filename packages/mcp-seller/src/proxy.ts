import { randomUUID } from "node:crypto";

export interface ProxyCall {
  method: "GET" | "POST" | "DELETE";
  /** Can include a query string. */
  path: string;
  body?: unknown;
  /** The buyer, for the proxy's per-payer limits. */
  payer: string;
  /** The most this call may cost, in micro-USD. */
  maxCost: number;
}

export interface ProxyResult {
  /** Pass it to `costReporter` to report the cost of this call. */
  invocationId: string;
  ok: boolean;
  status: number;
  text: string;
  /** In micro-USD. Missing if the call did not reach the provider. */
  cost?: number;
  /** A job's final cost in micro-USD, once the proxy has settled it. */
  jobCost?: number;
}

export interface ProxyOptions {
  baseUrl: string;
  token: string;
  /** The provider's id in the proxy, such as `firecrawl`. */
  provider: string;
  /** Must be longer than the proxy's own timeout for the provider. */
  timeoutMs: number;
}

/** Does not throw. The buyer has already paid, so a network error must return a failed result to refund. */
export function proxyClient(options: ProxyOptions) {
  const { baseUrl, token, provider, timeoutMs } = options;
  return async function call({
    method,
    path,
    body,
    payer,
    maxCost,
  }: ProxyCall): Promise<ProxyResult> {
    const invocationId = randomUUID();
    try {
      const response = await fetch(`${baseUrl}/${provider}${path}`, {
        method,
        headers: {
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-invocation-id": invocationId,
          "x-payer": payer,
          "x-max-cost": String(maxCost),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      return {
        invocationId,
        ok: response.ok,
        status: response.status,
        text: await response.text(),
        cost: numberHeader(response.headers.get("x-proxy-cost")),
        jobCost: numberHeader(response.headers.get("x-proxy-job-cost")),
      };
    } catch (error) {
      console.error("proxy call failed:", invocationId, error);
      return {
        invocationId,
        ok: false,
        status: 502,
        text: "the API proxy did not answer",
      };
    }
  };
}

export type CallProxy = ReturnType<typeof proxyClient>;

const REPORT_RETRIES_MS = [1_000, 10_000, 60_000];

/** For providers that do not return a cost, such as X. Costs are in micro-USD. */
export function costReporter({
  baseUrl,
  token,
}: Pick<ProxyOptions, "baseUrl" | "token">) {
  /** Does not throw. If all retries fail, the proxy counts the full cap for this call. */
  return async function report(invocationId: string, cost: number) {
    let failure: unknown;
    for (const delay of [0, ...REPORT_RETRIES_MS]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      try {
        const response = await fetch(
          `${baseUrl}/invocations/${invocationId}/cost`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ cost }),
            signal: AbortSignal.timeout(10_000),
          },
        );
        if (response.ok) return;
        failure = `${response.status}: ${await response.text()}`;
        // Do not retry a 4xx. A 409 can mean that an earlier try worked.
        if (response.status < 500) break;
      } catch (error) {
        failure = error;
      }
    }
    console.error("cost not reported:", { invocationId, cost }, failure);
  };
}

export type ReportCost = ReturnType<typeof costReporter>;

/** Whole micro-USD; `undefined` if missing or malformed. */
function numberHeader(value: string | null): number | undefined {
  const micros = Number(value?.trim() || Number.NaN);
  return Number.isSafeInteger(micros) && micros >= 0 ? micros : undefined;
}
