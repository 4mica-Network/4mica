import { randomUUID } from "node:crypto";
import type { Prisma, TunnelStatus } from "@4mica/db";
import { createScopedLogger } from "@logger/index";
import { getTunnelProvider } from "@services/tunnels/index";
import {
  abandonCleanup,
  adoptProviderId,
  type BeginClose,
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
const CLEANUP_CONCURRENCY = 4;
const CLOSE_WAIT_MS = 3_000;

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

export const PROVISION_SETTLE_MS = 15 * 60_000;
const RECHECK_MS = 60_000;

class LostClaim extends Error {}

type TunnelRecord = NonNullable<Awaited<ReturnType<typeof findTunnel>>>;

const adopt = async (
  row: TunnelRecord,
  claim: string,
  ids: Parameters<typeof adoptProviderId>[2],
) => {
  if (!(await adoptProviderId(row.id, claim, ids))) {
    throw new LostClaim();
  }
};

const releaseProvider = async (
  row: TunnelRecord,
  claim: string,
  now: Date,
): Promise<{ recheckAt: Date | null; settled: boolean }> => {
  const uncertain =
    row.provisionedAt === null && row.provisionSettledAt === null;
  if (!row.providerCredentialId && !row.providerDomainId && !uncertain) {
    return { recheckAt: null, settled: false };
  }
  const provider = getTunnelProvider();
  if (!provider) {
    throw new Error("NGROK_API_KEY is unset; provider resources remain");
  }

  let credentialId = row.providerCredentialId;
  let domainId = row.providerDomainId;
  let moreFound = false;
  if (uncertain && !credentialId) {
    const found = await provider.findCredentials(providerDescription(row.id));
    if (found.length > 0) {
      await adopt(row, claim, { providerCredentialId: found[0] });
      credentialId = found[0];
      moreFound = found.length > 1;
    }
  }
  if (uncertain && !domainId) {
    const found = await provider.findDomain(row.domain);
    if (found) {
      await adopt(row, claim, { providerDomainId: found });
      domainId = found;
    }
  }

  let stillConnected: string | null = null;
  if (credentialId) {
    await provider.revokeCredential(credentialId);
    const stop = await provider.stopSessions(credentialId);
    if (stop.remaining > 0) {
      stillConnected = `${stop.remaining} ngrok session(s) still connected after stop was requested${stop.refused > 0 ? `; ${stop.refused} refused it (ERR_NGROK_805)` : ""}`;
    }
  }
  if (domainId) {
    await provider.releaseDomain(domainId);
    await forgetProviderId(row.id, claim, { providerDomainId: domainId });
  }
  if (stillConnected) {
    throw new Error(stillConnected);
  }
  if (credentialId) {
    await forgetProviderId(row.id, claim, {
      providerCredentialId: credentialId,
    });
  }

  if (!uncertain) {
    return { recheckAt: null, settled: false };
  }
  const settlesAt = row.createdAt.getTime() + PROVISION_SETTLE_MS;
  if (moreFound) {
    return { recheckAt: now, settled: false };
  }
  if (now.getTime() < settlesAt) {
    return {
      recheckAt: new Date(Math.min(now.getTime() + RECHECK_MS, settlesAt)),
      settled: false,
    };
  }
  return { recheckAt: null, settled: true };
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
    const released = await releaseProvider(row, claim, now);
    const outcome = await finishCleanup(
      id,
      claim,
      finalStatus(row.closeReason),
      now,
      released,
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
    if (error instanceof LostClaim) {
      return false;
    }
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

const quietly = <T>(
  work: Promise<T>,
  fallback: T,
  message: string,
  id?: string,
) =>
  work.catch((error) => {
    logger.warn(message, { tunnelId: id, error: describe(error) });
    return fallback;
  });

export const closeTunnel = async (
  id: string,
  reason: CloseReason,
  now = new Date(),
): Promise<BeginClose> => {
  const begun = await beginClose(id, reason, now);
  if (begun === "closing") {
    const cleanup = quietly(
      cleanupTunnel(id, now),
      false,
      "Tunnel cleanup deferred to the sweeper",
      id,
    );
    await Promise.race([
      cleanup,
      new Promise((resolve) => setTimeout(resolve, CLOSE_WAIT_MS).unref()),
    ]);
  }
  return begun;
};

export const closeTunnelsWhere = async (
  where: Prisma.TunnelWhereInput,
  reason: CloseReason,
): Promise<number> => {
  const ids = await liveTunnelIds(where);
  const closing: string[] = [];
  for (const id of ids) {
    const begun = await quietly(
      beginClose(id, reason, new Date()),
      "missing",
      "Could not close tunnel; the sweeper will",
      id,
    );
    if (begun === "closing") {
      closing.push(id);
    }
  }
  await Promise.all(
    closing.map((id) =>
      quietly(
        cleanupTunnel(id),
        false,
        "Tunnel cleanup deferred to the sweeper",
        id,
      ),
    ),
  );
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

export const expireTunnels = async (at?: Date): Promise<number> => {
  let closed = 0;
  for (const { id } of await dueToClose(at ?? new Date(), SWEEP_BATCH)) {
    const begun = await quietly(
      beginClose(id, "if_due", at ?? new Date()),
      "missing",
      "Could not expire tunnel; will retry",
      id,
    );
    if (begun === "closing") {
      closed += 1;
    }
  }
  return closed;
};

export const cleanupDueTunnels = async (at?: Date): Promise<void> => {
  const queue = (await dueForCleanup(at ?? new Date(), SWEEP_BATCH)).map(
    (row) => row.id,
  );
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      await quietly(
        cleanupTunnel(id, at ?? new Date()),
        false,
        "Tunnel cleanup failed; will retry",
        id,
      );
    }
  };
  await Promise.all(Array.from({ length: CLEANUP_CONCURRENCY }, worker));
};

export const sweepTunnels = async (at?: Date): Promise<void> => {
  await expireTunnels(at);
  await cleanupDueTunnels(at);
};
