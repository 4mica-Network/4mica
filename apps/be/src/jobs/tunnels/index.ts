import { config } from "@config/index";
import {
  cleanupDueTunnels,
  expireTunnels,
} from "@controllers/tunnels/lifecycle";
import { createScopedLogger } from "@logger/index";

const logger = createScopedLogger("tunnels");

interface Loop {
  timer?: NodeJS.Timeout;
  running?: Promise<unknown>;
}

const loops: Record<"expire" | "cleanup", Loop> = { expire: {}, cleanup: {} };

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

const start = (name: keyof typeof loops, work: () => Promise<unknown>) => {
  const loop = loops[name];
  if (loop.timer) {
    return;
  }
  tick(name, work);
  loop.timer = setInterval(() => tick(name, work), config.tunnels.sweepMs);
  loop.timer.unref();
};

export const startTunnelSweeper = (): void => {
  start("expire", () => expireTunnels());
  start("cleanup", () => cleanupDueTunnels());
};

export const stopTunnelSweeper = async (): Promise<void> => {
  for (const loop of Object.values(loops)) {
    clearInterval(loop.timer);
    loop.timer = undefined;
  }
  await Promise.all(Object.values(loops).map((loop) => loop.running));
};
