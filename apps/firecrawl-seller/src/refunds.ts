import type { PaymentRequirements } from "@4mica/x402";
import { type Billing, RefundRefused } from "./billing.js";

export interface Refund {
  cap: PaymentRequirements;
  buyer: string;
  /** What the call cost, in the cap's asset units. */
  used: string;
}

interface Refused {
  refund: Refund;
  /** When it was first refused. */
  since: number;
}

// A refund still refused after a day is given up on and logged.
const RETRY_FOR_MS = 24 * 60 * 60 * 1000;

/** Pays buyers back the part of their cap a call did not use. */
// shortcut: in memory, so a restart forgets refused refunds; persist them before running more than one instance.
export class Refunds {
  private refused: Refused[] = [];

  constructor(private readonly billing: Billing) {}

  /** Refunds now and returns a note for the buyer. A refused refund is kept for `retry`. */
  pay(refund: Refund): Promise<string> {
    return this.attempt(refund, Date.now());
  }

  // Netting credit is per cycle, so a refund refused now can succeed once the seller is paid again.
  async retry() {
    const refused = this.refused;
    this.refused = [];
    for (const { refund, since } of refused) {
      if (Date.now() - since > RETRY_FOR_MS) {
        console.error("refund given up after a day of refusals:", refund);
        continue;
      }
      await this.attempt(refund, since);
    }
  }

  private async attempt(refund: Refund, since: number): Promise<string> {
    const { cap, buyer, used } = refund;
    const cost = `Cost ${used} of a ${cap.amount} cap`;
    try {
      const refunded = await this.billing.refund(cap, buyer, used);
      return `${cost}; refunded ${refunded ?? 0}.`;
    } catch (error) {
      console.error("refund failed:", error);
      // Anything else may have paid, and trying again could refund twice.
      if (!(error instanceof RefundRefused)) {
        return `${cost}; the refund may not have gone through.`;
      }
      this.refused.push({ refund, since });
      return `${cost}; the refund was refused for now and will be retried.`;
    }
  }
}
