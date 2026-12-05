import { config } from "@config/index";
import {
  cleanupDueTunnels,
  expireTunnels,
  reconcileProvider,
} from "@controllers/tunnels/lifecycle";
import { createScopedLogger } from "@logger/index";

const logger = createScopedLogger("tunnels");

interface Loop {
  timer?: NodeJS.Timeout;
  running?: Promise<unknown>;
}

const RECONCILE_MS = 60 * 60_000;

const loops: Record<"expire" | "cleanup" | "reconcile", Loop> = {
  expire: {},
  cleanup: {},
  reconcile: {},
};

const tick = (name: keyof typeof loops, work: () => Promise<unknown>) => {
  const loop = loops[name];
  if (loop.running) {
    return;
  }
  loop.running = work()
    .catch((error) => {
      logger.error(`Tunnel ${name} sweep failed`, {
        error: error instanceof Error ? error.message : String(error),
      });
    })
    .finally(() => {
      loop.running = undefined;
    });
};

const start = (
  name: keyof typeof loops,
  work: () => Promise<unknown>,
  everyMs: number,
  { now }: { now: boolean },
) => {
  const loop = loops[name];
  if (loop.timer) {
    return;
  }
  if (now) {
    tick(name, work);
  }
  loop.timer = setInterval(() => tick(name, work), everyMs);
  loop.timer.unref();
};

export const startTunnelSweeper = (): void => {
  start("expire", () => expireTunnels(), config.tunnels.sweepMs, { now: true });
  start("cleanup", () => cleanupDueTunnels(), config.tunnels.sweepMs, {
    now: true,
  });
  start("reconcile", () => reconcileProvider({ apply: true }), RECONCILE_MS, {
    now: false,
  });
};

export const stopTunnelSweeper = async (): Promise<void> => {
  for (const loop of Object.values(loops)) {
    clearInterval(loop.timer);
    loop.timer = undefined;
  }
  await Promise.all(Object.values(loops).map((loop) => loop.running));
};
