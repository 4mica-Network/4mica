import type { PaymentRequirements } from "@4mica/x402";

export interface Job {
  buyer: string;
  cap: PaymentRequirements;
  /** The path that started it, and that its status and cancel tools follow. */
  path: string;
  refunded: boolean;
  startedAt: number;
}

// Firecrawl keeps a job's results for a day; it cannot be followed after that.
const TTL_MS = 24 * 60 * 60 * 1000;

/** Jobs whose cap is held until they finish. */
export class Jobs {
  private readonly jobs = new Map<string, Job>();

  start(id: string, job: Pick<Job, "buyer" | "cap" | "path">) {
    const now = Date.now();
    for (const [old, { startedAt }] of this.jobs) {
      if (now - startedAt > TTL_MS) this.jobs.delete(old);
    }
    this.jobs.set(id, { ...job, refunded: false, startedAt: now });
  }

  find(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  /** Marks the job refunded; `false` when it already was. */
  claimRefund(job: Job): boolean {
    if (job.refunded) return false;
    job.refunded = true;
    return true;
  }
}
