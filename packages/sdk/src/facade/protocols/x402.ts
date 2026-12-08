import type { Client } from "@/client";
import type {
  PaymentAttempt,
  PaymentProtocol,
  PaymentTerms,
} from "@/facade/protocols/types";
import { resolveNetwork } from "@/networks";
import { isRecord } from "@/serde";
import { parseU256 } from "@/utils";
import { X402Flow } from "@/x402";
import { base64ToUtf8 } from "@/x402/base64";
import {
  type PaymentRequirements,
  PaymentRequirementsV1,
  PaymentRequirementsV2,
  SCHEME_4MICA_CREDIT,
  X402PaymentRequired,
} from "@/x402/models";

interface X402Offer {
  required: Record<string, unknown>;
  requirements: PaymentRequirements;
}

// v2 sends requirements in the `PAYMENT-REQUIRED` header, v1 in the body.
async function readRequired(
  response: Response,
): Promise<Record<string, unknown> | undefined> {
  const header = response.headers.get("PAYMENT-REQUIRED");
  try {
    const raw: unknown = JSON.parse(
      header ? base64ToUtf8(header.trim()) : await response.text(),
    );
    return isRecord(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

function decodeHeader(
  header: string | null,
): Record<string, unknown> | undefined {
  if (!header) return undefined;
  try {
    const raw: unknown = JSON.parse(base64ToUtf8(header.trim()));
    return isRecord(raw) ? raw : undefined;
  } catch {
    return undefined;
  }
}

// v2 answers in `PAYMENT-RESPONSE`, v1 in `X-PAYMENT-RESPONSE`.
const settlementOf = (response: Response) =>
  decodeHeader(
    response.headers.get("PAYMENT-RESPONSE") ??
      response.headers.get("X-PAYMENT-RESPONSE"),
  );

// The SDK's own paywall answers v1 with v2-shaped (`amount`) entries.
function requirementsOf(
  version: number,
  entry: Record<string, unknown>,
): PaymentRequirements {
  return version === 2
    ? PaymentRequirementsV2.fromRaw(entry)
    : PaymentRequirementsV1.fromRaw({
        ...entry,
        maxAmountRequired: entry.maxAmountRequired ?? entry.amount,
      });
}

export const x402Protocol: PaymentProtocol = {
  name: "x402",

  async terms(response: Response): Promise<PaymentTerms[]> {
    const required = await readRequired(response);
    const version = Number(required?.x402Version);
    if (!required || (version !== 1 && version !== 2)) return [];
    const accepts = Array.isArray(required.accepts) ? required.accepts : [];

    const terms: PaymentTerms[] = [];
    for (const entry of accepts) {
      if (!isRecord(entry) || entry.scheme !== SCHEME_4MICA_CREDIT) continue;
      let requirements: PaymentRequirements;
      let amount: bigint;
      try {
        requirements = requirementsOf(version, entry);
        amount = parseU256(requirements.amount);
      } catch {
        continue;
      }
      terms.push({
        protocol: "x402",
        network:
          resolveNetwork(requirements.network)?.info.caip2 ??
          requirements.network,
        asset: requirements.asset,
        amount,
        payTo: requirements.payTo,
        offer: { required, requirements } satisfies X402Offer,
      });
    }
    return terms;
  },

  async pay(
    terms: PaymentTerms,
    client: Client,
    options: { reqId?: bigint } = {},
  ): Promise<PaymentAttempt> {
    const { required, requirements } = terms.offer as X402Offer;
    const flow = X402Flow.fromClient(client);
    if (requirements instanceof PaymentRequirementsV2) {
      // Only the option `terms` validated: a malformed sibling must not stop
      // this one being signed.
      const signed = await flow.signPaymentV2(
        X402PaymentRequired.fromRaw({
          ...required,
          accepts: [requirements.toPayload()],
        }),
        requirements,
        options,
      );
      return {
        headers: { "PAYMENT-SIGNATURE": signed.header },
        reqId: signed.request.payload.reqId,
      };
    }
    const signed = await flow.signPayment(requirements, options);
    return {
      headers: { "X-PAYMENT": signed.header },
      reqId: signed.request.payload.reqId,
    };
  },

  settled(response: Response): boolean | undefined {
    const settlement = settlementOf(response);
    return settlement && settlement.success === true;
  },

  // A payment refused at settlement is described in PAYMENT-RESPONSE
  // (`errorReason`, with core's details in `extra`). A payment refused at
  // verification gets a new PAYMENT-REQUIRED whose `error` is the reason only.
  refusal(response: Response) {
    const settlement = settlementOf(response);
    if (settlement?.success === false) {
      return {
        errorReason: String(settlement.errorReason ?? ""),
        extra: isRecord(settlement.extra) ? settlement.extra : undefined,
      };
    }
    const error = decodeHeader(response.headers.get("PAYMENT-REQUIRED"))?.error;
    return typeof error === "string" ? { errorReason: error } : undefined;
  },
};
