import { config } from "@config/index";
import { sweepTunnels } from "@controllers/tunnels/lifecycle";
import { createScopedLogger } from "@logger/index";

const logger = createScopedLogger("tunnels");

let timer: NodeJS.Timeout | undefined;
let running: Promise<void> | undefined;

const tick = () => {
  if (running) {
    return;
  }
  running = sweepTunnels()
    .catch((error) => {
      logger.error("Tunnel sweep failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    })
    .finally(() => {
      running = undefined;
    });
};

export const startTunnelSweeper = (): void => {
  if (timer) {
    return;
  }
  tick();
  timer = setInterval(tick, config.tunnels.sweepMs);
  timer.unref();
};

export const stopTunnelSweeper = async (): Promise<void> => {
  if (timer) {
    clearInterval(timer);
    timer = undefined;
  }
  await running;
};
