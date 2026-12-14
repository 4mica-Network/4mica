import type { PaymentRequirements } from "@4mica/x402";

export interface Job {
  id: string;
  buyer: string;
  cap: PaymentRequirements;
  /** Its status and cancel endpoints are under this path. */
  path: string;
  refunded: boolean;
  startedAt: number;
}

// Firecrawl keeps a job for a day.
const TTL_MS = 24 * 60 * 60 * 1000;

/** Jobs whose cap is held until they finish. */
// shortcut: in memory, so a restart forgets unrefunded jobs; persist them before running more than one instance.
export class Jobs {
  private readonly jobs = new Map<string, Job>();

  start(job: Pick<Job, "id" | "buyer" | "cap" | "path">) {
    this.jobs.set(job.id, { ...job, refunded: false, startedAt: Date.now() });
  }

  find(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  /** Drops jobs too old to follow; they keep their cap. */
  unrefunded(): Job[] {
    const now = Date.now();
    for (const job of this.jobs.values()) {
      if (now - job.startedAt <= TTL_MS) continue;
      this.jobs.delete(job.id);
      if (!job.refunded) console.error("job never finished; cap kept:", job);
    }
    return [...this.jobs.values()].filter((job) => !job.refunded);
  }

  /** `false` when already refunded. */
  claimRefund(job: Job): boolean {
    if (job.refunded) return false;
    job.refunded = true;
    return true;
  }
}
