import { config } from "@config/index";
import { createScopedLogger } from "@logger/index";
import type { Queue, Worker } from "bullmq";
import { runSpendUsageVerification } from "./processor";
import { createQueue, createWorker, ensureScheduler } from "./queue";

const logger = createScopedLogger("spend-usage");

let queue: Queue | undefined;
let worker: Worker | undefined;
let stopping = false;

export const startSpendUsage = async (): Promise<boolean> => {
  const url = config.onboarding.valkeyUrl;
  if (!url) {
    logger.warn(
      "spend usage verification disabled: VALKEY_URL is unset, so counter drift is neither reported nor repaired",
    );
    return false;
  }

  stopping = false;
  queue = createQueue(url);
  worker = createWorker(url, () =>
    runSpendUsageVerification({ logger, shouldStop: () => stopping }),
  );

  worker.on("error", (error) => {
    logger.error("spend usage: worker connection error", { error });
  });

  worker.on("failed", (_job, error) => {
    logger.error("spend usage: verification run failed", { error });
  });

  await ensureScheduler(queue);
  logger.info("spend usage verification started");

  return true;
};

export const stopSpendUsage = async (): Promise<void> => {
  stopping = true;

  await worker?.close();
  await queue?.close();

  worker = undefined;
  queue = undefined;
};
