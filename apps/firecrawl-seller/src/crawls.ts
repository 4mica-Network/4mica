import type { PaymentRequirements } from "@4mica/x402";

export interface Crawl {
  buyer: string;
  cap: PaymentRequirements;
  refunded: boolean;
  startedAt: number;
}

// Firecrawl keeps a crawl's results for a day; it cannot be polled after that.
const TTL_MS = 24 * 60 * 60 * 1000;

/** Crawls whose cap is held until they finish. */
// shortcut: in memory, so a restart forgets unrefunded crawls; persist them before running more than one instance.
export class Crawls {
  private readonly crawls = new Map<string, Crawl>();

  start(id: string, buyer: string, cap: PaymentRequirements) {
    const now = Date.now();
    for (const [old, crawl] of this.crawls) {
      if (now - crawl.startedAt > TTL_MS) this.crawls.delete(old);
    }
    this.crawls.set(id, { buyer, cap, refunded: false, startedAt: now });
  }

  find(id: string): Crawl | undefined {
    return this.crawls.get(id);
  }

  /** Marks the crawl refunded; `false` when it already was. */
  claimRefund(crawl: Crawl): boolean {
    if (crawl.refunded) return false;
    crawl.refunded = true;
    return true;
  }
}
