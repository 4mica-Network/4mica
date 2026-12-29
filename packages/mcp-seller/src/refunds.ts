import type { PaymentPayload, PaymentRequirements } from "@4mica/x402";
import { type Billing, type RefundOutcome, refundFor } from "./billing.js";

export interface Refund {
  cap: PaymentRequirements;
  buyer: string;
  /** What the call cost, in the cap's asset units. */
  used: string;
}

/** What the buyer is told about a paid call. Amounts are in the cap's asset units. */
export interface Charge {
  cap: string;
  cost: string;
  refund: string;
  status: "settled" | "refund_pending";
}

interface Pending {
  refund: Refund;
  amount: bigint;
  since: number;
  /** Kept while its outcome is unknown, to resend unchanged. */
  sent?: PaymentPayload;
}

const RETRY_FOR_MS = 24 * 60 * 60 * 1000;

// Core checks these before it finds the guarantee a resent refund already got, so the first send
// may have been paid.
const AMBIGUOUS_ON_RESEND = /cycle_mismatch|stale_timestamp|duplicate_request/;

/** Pays buyers back what their cap did not use. */
// TODO: in memory, persist them before running more than one instance.
export class Refunds {
  private pending: Pending[] = [];

  constructor(private readonly billing: Billing) {}

  async pay(refund: Refund): Promise<Charge> {
    const { cap, used } = refund;
    const amount = refundFor(cap, used);
    const paid =
      amount === 0n ||
      (await this.attempt({ refund, amount, since: Date.now() }));
    return {
      cap: cap.amount,
      cost: used,
      refund: amount.toString(),
      status: paid ? "settled" : "refund_pending",
    };
  }

  // A refused refund can pass once the seller is paid again in the cycle.
  async retry() {
    const pending = this.pending;
    this.pending = [];
    for (const entry of pending) {
      if (Date.now() - entry.since > RETRY_FOR_MS) {
        console.error("refund given up after a day:", entry.refund);
        continue;
      }
      await this.attempt(entry);
    }
  }

  private async attempt(entry: Pending): Promise<boolean> {
    const resend = entry.sent !== undefined;
    let outcome: RefundOutcome;
    try {
      const { cap, buyer } = entry.refund;
      entry.sent ??= await this.billing.signRefund(cap, buyer, entry.amount);
      outcome = await this.billing.sendRefund(entry.sent);
    } catch (error) {
      // If sending threw, the same refund is resent next time.
      outcome = { status: "unknown", reason: String(error) };
    }

    if (outcome.status === "paid") return true;
    if (
      outcome.status === "refused" &&
      resend &&
      AMBIGUOUS_ON_RESEND.test(outcome.reason)
    ) {
      console.error("refund may have been paid; check by hand:", {
        refund: entry.refund,
        reason: outcome.reason,
      });
      return false;
    }
    console.error(`refund ${outcome.status}:`, outcome.reason);
    if (outcome.status === "refused") entry.sent = undefined;
    this.pending.push(entry);
    return false;
  }
}

export function describeCharge({ cap, cost, refund, status }: Charge): string {
  const costOfCap = `Cost ${cost} of a ${cap} cap`;
  if (refund === "0") return `${costOfCap}; nothing to refund.`;
  return status === "settled"
    ? `${costOfCap}; refunded ${refund}.`
    : `${costOfCap}; the refund of ${refund} is pending and will be retried.`;
}
