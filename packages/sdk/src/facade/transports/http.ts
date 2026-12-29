import type { PaymentTransport } from "@/facade/protocols/types";
import {
  type MppCredential,
  parseChallenges,
  parseReceipt,
  serializeCredential,
} from "@/mpp";
import { isRecord } from "@/serde";
import { base64ToUtf8, utf8ToBase64 } from "@/x402/base64";

function decode(header: string | null): unknown {
  if (!header) return undefined;
  try {
    return JSON.parse(base64ToUtf8(header.trim()));
  } catch {
    return undefined;
  }
}

/**
 * x402 over HTTP:
 * - asks:    402, request in `PAYMENT-REQUIRED` (v2) or the body (v1)
 * - pays:    `PAYMENT-SIGNATURE` (v2) or `X-PAYMENT` (v1)
 * - reports: `PAYMENT-RESPONSE` (v2) or `X-PAYMENT-RESPONSE` (v1)
 */
export const httpTransport: PaymentTransport<Request, Response> = {
  async required(response) {
    if (response.status !== 402) return undefined;
    const header = response.headers.get("PAYMENT-REQUIRED");
    if (header) return decode(header) ?? null;
    try {
      return JSON.parse(await response.clone().text());
    } catch {
      return null;
    }
  },

  attach(request, payment) {
    const headers = new Headers(request.headers);
    const version = isRecord(payment) ? payment.x402Version : undefined;
    headers.set(
      version === 1 ? "X-PAYMENT" : "PAYMENT-SIGNATURE",
      utf8ToBase64(JSON.stringify(payment)),
    );
    // A clone, so the request can be paid again: building one takes its body.
    return new Request(request.clone(), { headers });
  },

  report: (response) =>
    decode(
      response.headers.get("PAYMENT-RESPONSE") ??
        response.headers.get("X-PAYMENT-RESPONSE"),
    ),

  delivered: (response) => response.ok,
};

export const mppHttpTransport: PaymentTransport<Request, Response> = {
  async required(response) {
    if (response.status !== 402) return undefined;
    const header = response.headers.get("WWW-Authenticate");
    let problem: unknown;
    try {
      problem = JSON.parse(await response.clone().text());
    } catch {
      problem = undefined;
    }
    return {
      challenges: header ? parseChallenges(header) : [],
      problem: isRecord(problem) ? problem : undefined,
    };
  },

  attach(request, payment) {
    const credential = payment as MppCredential;
    const headers = new Headers(request.headers);
    const name = credential.challenge.header;
    headers.set(
      typeof name === "string" ? name : "Authorization",
      serializeCredential(credential),
    );
    return new Request(request.clone(), { headers });
  },

  report(response) {
    const header = response.headers.get("Payment-Receipt");
    if (!header) return undefined;
    try {
      return parseReceipt(header);
    } catch {
      return undefined;
    }
  },

  delivered: (response) => response.ok,
};
