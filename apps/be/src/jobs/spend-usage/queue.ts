import type { ConnectionOptions } from "bullmq";
import { Queue, Worker } from "bullmq";
import type { SpendUsageSummary } from "./processor";

export const QUEUE_NAME = "spend-usage";
export const RUN_JOB_NAME = "verify";
export const SCHEDULER_KEY = "spend-usage-verify";
export const VERIFY_EVERY_MS = 3_600_000;

const PREFIX = "4mica";

const connectionFor = (url: string): ConnectionOptions => ({
  url,
  maxRetriesPerRequest: null,
});

export const createQueue = (url: string): Queue =>
  new Queue(QUEUE_NAME, {
    connection: connectionFor(url),
    prefix: PREFIX,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: { count: 48 },
      removeOnFail: { count: 48 },
    },
  });

export const ensureScheduler = async (queue: Queue): Promise<void> => {
  await queue.upsertJobScheduler(
    SCHEDULER_KEY,
    { every: VERIFY_EVERY_MS },
    { name: RUN_JOB_NAME },
  );
};

export const createWorker = (
  url: string,
  run: () => Promise<SpendUsageSummary>,
): Worker =>
  new Worker(QUEUE_NAME, async () => run(), {
    connection: connectionFor(url),
    prefix: PREFIX,
    concurrency: 1,
    lockDuration: 600_000,
  });
