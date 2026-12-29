import type { PaymentProtocol, PaymentTerms } from "@/facade/protocols/types";
import { mppHttpTransport } from "@/facade/transports/http";
import { mppMcpTransport } from "@/facade/transports/mcp";
import {
  type CreditCharge,
  creditCharge,
  isCreditCharge,
  isExpired,
  type MppChallenge,
  MppFlow,
} from "@/mpp";
import { isRecord } from "@/serde";

function mppTerms(required: unknown): PaymentTerms[] {
  if (!isRecord(required) || !Array.isArray(required.challenges)) return [];
  const terms: PaymentTerms[] = [];
  for (const challenge of required.challenges as MppChallenge[]) {
    if (!isCreditCharge(challenge) || isExpired(challenge)) continue;
    let charge: CreditCharge;
    try {
      charge = creditCharge(challenge);
    } catch {
      continue;
    }
    terms.push({
      protocol: "mpp",
      network: charge.network,
      asset: charge.asset,
      amount: charge.amount,
      payTo: charge.recipient,
      offer: challenge,
    });
  }
  return terms;
}

export const mppProtocol: PaymentProtocol = {
  name: "mpp",
  transports: { http: mppHttpTransport, mcp: mppMcpTransport },
  terms: mppTerms,

  async pay(terms, client) {
    const signed = await MppFlow.fromClient(client).signCharge(
      terms.offer as MppChallenge,
    );
    return { payment: signed.credential, reqId: signed.reqId };
  },

  settled: (report) =>
    isRecord(report) ? report.status === "success" : undefined,

  refusal(_report, required) {
    const problem = isRecord(required) ? required.problem : undefined;
    if (!isRecord(problem)) return undefined;
    const { details, detail } = problem;
    if (isRecord(details) && typeof details.errorReason === "string") {
      return {
        errorReason: details.errorReason,
        extra: isRecord(details.extra) ? details.extra : undefined,
      };
    }
    const code =
      typeof detail === "string"
        ? detail.match(/invalid_4mica_credit_\w+/)?.[0]
        : undefined;
    return code ? { errorReason: code } : undefined;
  },
};
