import type { Client } from "@/client";
import type { PaymentProtocol, PaymentTerms } from "@/facade/protocols/types";
import { resolveNetwork } from "@/networks";
import { isRecord } from "@/serde";
import { parseU256 } from "@/utils";
import { X402Flow } from "@/x402";
import {
  type PaymentRequirements,
  PaymentRequirementsV1,
  PaymentRequirementsV2,
  SCHEME_4MICA_CREDIT,
  type X402PaymentEnvelope,
  X402PaymentRequired,
} from "@/x402/models";

interface X402Offer {
  required: Record<string, unknown>;
  requirements: PaymentRequirements;
}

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

function x402Terms(required: unknown): PaymentTerms[] {
  if (!isRecord(required)) return [];
  const version = Number(required.x402Version);
  if (version !== 1 && version !== 2) return [];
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
}

async function signX402(
  terms: PaymentTerms,
  client: Client,
): Promise<X402PaymentEnvelope> {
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
    );
    return signed.envelope;
  }
  return (await flow.signPayment(requirements)).envelope;
}

export const x402Protocol: PaymentProtocol = {
  name: "x402",
  terms: x402Terms,
  pay: signX402,
  settled: (report) => (isRecord(report) ? report.success === true : undefined),
};
