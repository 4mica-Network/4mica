import type { Prisma, TunnelStatus } from "@4mica/db";
import { createScopedLogger } from "@logger/index";
import { getTunnelProvider } from "@services/tunnels/index";
import {
  beginClose,
  type CloseReason,
  claimCleanup,
  dueForCleanup,
  dueToClose,
  findTunnel,
  finishCleanup,
  liveTunnelIds,
  retryCleanupLater,
} from "./repository";

const logger = createScopedLogger("tunnels");

export const MAX_CLEANUP_ATTEMPTS = 12;
const CLAIM_MS = 60_000;
const SWEEP_BATCH = 100;

const backoffMs = (attempts: number): number =>
  Math.min(30_000 * 2 ** (attempts - 1), 60 * 60_000);

const finalStatus = (reason: string | null): TunnelStatus =>
  reason === "expired"
    ? "EXPIRED"
    : reason === "provision_failed"
      ? "FAILED"
      : "CLOSED";

const describe = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 500);

export const cleanupTunnel = async (
  id: string,
  now = new Date(),
): Promise<boolean> => {
  if (!(await claimCleanup(id, now, new Date(now.getTime() + CLAIM_MS)))) {
    return false;
  }
  const row = await findTunnel(id);
  if (!row) {
    return false;
  }

  try {
    const provider = getTunnelProvider();
    const owesProvider = row.providerCredentialId || row.providerDomainId;
    if (owesProvider && !provider) {
      throw new Error("NGROK_API_KEY is unset; provider resources remain");
    }
    if (provider && row.providerCredentialId) {
      await provider.revokeCredential(row.providerCredentialId);
      await provider.stopSessions(row.providerCredentialId);
    }
    if (provider && row.providerDomainId) {
      await provider.releaseDomain(row.providerDomainId);
    }
    await finishCleanup(id, finalStatus(row.closeReason));
    logger.info("Tunnel closed", { tunnelId: id, reason: row.closeReason });
    return true;
  } catch (error) {
    const attempts = row.cleanupAttempts + 1;
    if (attempts >= MAX_CLEANUP_ATTEMPTS) {
      await finishCleanup(id, "FAILED", describe(error));
      logger.error("Tunnel cleanup gave up; provider resources may remain", {
        tunnelId: id,
        credentialId: row.providerCredentialId,
        domainId: row.providerDomainId,
        error: describe(error),
      });
      return false;
    }
    await retryCleanupLater(
      id,
      attempts,
      new Date(now.getTime() + backoffMs(attempts)),
      describe(error),
    );
    logger.warn("Tunnel cleanup failed; will retry", {
      tunnelId: id,
      attempts,
      error: describe(error),
    });
    return false;
  }
};

export const closeTunnel = async (
  id: string,
  reason: CloseReason,
  now = new Date(),
): Promise<"closing" | "already" | "missing"> => {
  const begun = await beginClose(id, reason, now);
  if (begun === "closing") {
    await cleanupTunnel(id, now).catch((error) =>
      logger.warn("Tunnel cleanup deferred to the sweeper", {
        tunnelId: id,
        error: describe(error),
      }),
    );
  }
  return begun;
};

export const closeTunnelsWhere = async (
  where: Prisma.TunnelWhereInput,
  reason: CloseReason,
): Promise<number> => {
  const ids = await liveTunnelIds(where);
  for (const id of ids) {
    await closeTunnel(id, reason).catch((error) =>
      logger.warn("Could not close tunnel; the sweeper will", {
        tunnelId: id,
        error: describe(error),
      }),
    );
  }
  return ids.length;
};

export const closeTunnelsQuietly = (
  where: Prisma.TunnelWhereInput,
  reason: CloseReason,
): void => {
  void closeTunnelsWhere(where, reason).catch((error) =>
    logger.warn("Could not look up tunnels to close", {
      error: describe(error),
    }),
  );
};

export const sweepTunnels = async (now = new Date()): Promise<void> => {
  for (const row of await dueToClose(now, SWEEP_BATCH)) {
    const targetGone = Boolean(row.agent?.deletedAt ?? row.listing?.deletedAt);
    const sessionGone =
      row.cliSessionId === null ||
      row.cliSession?.revokedAt != null ||
      (row.cliSession?.expiresAt ?? now) <= now;
    await closeTunnel(
      row.id,
      targetGone
        ? "target_deleted"
        : sessionGone
          ? "session_revoked"
          : "expired",
      now,
    );
  }
  for (const row of await dueForCleanup(now, SWEEP_BATCH)) {
    await cleanupTunnel(row.id, now);
  }
};
