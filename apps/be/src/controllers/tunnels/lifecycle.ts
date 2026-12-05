import { randomUUID } from "node:crypto";
import type { Prisma, TunnelStatus } from "@4mica/db";
import { createScopedLogger } from "@logger/index";
import { getTunnelProvider } from "@services/tunnels/index";
import {
  abandonCleanup,
  beginClose,
  type CloseReason,
  claimCleanup,
  dueForCleanup,
  dueToClose,
  findTunnel,
  finishCleanup,
  forgetProviderId,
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

export const providerDescription = (id: string): string => `4mica tunnel ${id}`;

const releaseProvider = async (
  row: NonNullable<Awaited<ReturnType<typeof findTunnel>>>,
  claim: string,
): Promise<void> => {
  const provider = getTunnelProvider();
  const unrecorded = row.provisionedAt === null;
  const owesProvider =
    row.providerCredentialId || row.providerDomainId || unrecorded;
  if (!owesProvider) {
    return;
  }
  if (!provider) {
    throw new Error("NGROK_API_KEY is unset; provider resources remain");
  }

  const credentialIds = new Set(
    row.providerCredentialId ? [row.providerCredentialId] : [],
  );
  let domainId = row.providerDomainId;
  if (unrecorded) {
    for (const found of await provider.findCredentials(
      providerDescription(row.id),
    )) {
      credentialIds.add(found);
    }
    domainId ??= await provider.findDomain(row.domain);
  }

  let stillConnected = 0;
  for (const credentialId of credentialIds) {
    await provider.revokeCredential(credentialId);
    stillConnected += (await provider.stopSessions(credentialId))
      .stillConnected;
  }
  if (domainId) {
    await provider.releaseDomain(domainId);
    if (row.providerDomainId) {
      await forgetProviderId(row.id, claim, { providerDomainId: domainId });
    }
  }
  if (stillConnected > 0) {
    throw new Error(
      `${stillConnected} ngrok session(s) still connected after the credential was revoked; ngrok refused to stop them (ERR_NGROK_805)`,
    );
  }
  if (row.providerCredentialId) {
    await forgetProviderId(row.id, claim, {
      providerCredentialId: row.providerCredentialId,
    });
  }
};

export const cleanupTunnel = async (
  id: string,
  now = new Date(),
): Promise<boolean> => {
  const claim = randomUUID();
  if (
    !(await claimCleanup(id, claim, now, new Date(now.getTime() + CLAIM_MS)))
  ) {
    return false;
  }
  const row = await findTunnel(id);
  if (!row) {
    return false;
  }

  try {
    await releaseProvider(row, claim);
    const outcome = await finishCleanup(
      id,
      claim,
      finalStatus(row.closeReason),
      now,
    );
    if (outcome === "finished") {
      logger.info("Tunnel closed", { tunnelId: id, reason: row.closeReason });
      return true;
    }
    if (outcome === "owes_more") {
      logger.warn("Tunnel gained provider resources while closing; requeued", {
        tunnelId: id,
      });
    }
    return false;
  } catch (error) {
    const attempts = row.cleanupAttempts + 1;
    if (attempts >= MAX_CLEANUP_ATTEMPTS) {
      if (await abandonCleanup(id, claim, attempts, describe(error), now)) {
        logger.error(
          "Tunnel cleanup abandoned; provider resources remain. Run `pnpm --filter @4mica/be tunnels:reconcile` once the cause is fixed",
          {
            tunnelId: id,
            domain: row.domain,
            credentialId: row.providerCredentialId,
            domainId: row.providerDomainId,
            attempts,
            error: describe(error),
          },
        );
      }
      return false;
    }
    if (
      await retryCleanupLater(
        id,
        claim,
        attempts,
        new Date(now.getTime() + backoffMs(attempts)),
        describe(error),
      )
    ) {
      logger.warn("Tunnel cleanup failed; will retry", {
        tunnelId: id,
        attempts,
        error: describe(error),
      });
    }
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
