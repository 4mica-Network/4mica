import {
  type Prisma,
  prisma,
  type TunnelField,
  type TunnelStatus,
} from "@4mica/db";

export type TargetKind = "agent" | "listing";

export const ACTIVE_TUNNELS = {
  where: { status: "ACTIVE" },
  select: { tunnelUrl: true, field: true, expiresAt: true },
  orderBy: { createdAt: "asc" },
} as const;

export interface ActiveTunnel {
  url: string;
  field: TunnelField;
  expiresAt: Date;
}

export const activeTunnelsOf = (
  tunnels: { tunnelUrl: string; field: TunnelField; expiresAt: Date }[] = [],
): ActiveTunnel[] =>
  tunnels.map(({ tunnelUrl, field, expiresAt }) => ({
    url: tunnelUrl,
    field,
    expiresAt,
  }));

export const LIVE_STATUSES: TunnelStatus[] = ["PENDING", "ACTIVE", "CLOSING"];
const CLEANABLE_STATUSES: TunnelStatus[] = [
  "CLOSING",
  "CLOSED",
  "EXPIRED",
  "FAILED",
];
const TERMINAL_STATUSES: TunnelStatus[] = ["CLOSED", "EXPIRED", "FAILED"];
const QUOTA_LOCK = 1_953_393_664;

const HOLDS_QUOTA: Prisma.TunnelWhereInput[] = [
  { status: { in: LIVE_STATUSES } },
  { providerCredentialId: { not: null } },
  { providerDomainId: { not: null } },
  { cleanupAbandonedAt: { not: null } },
  { nextCleanupAt: { not: null } },
];

export type CloseReason =
  | "closed"
  | "expired"
  | "session_revoked"
  | "target_deleted"
  | "provision_failed";

const COLUMNS: Record<TargetKind, Record<TunnelField, string>> = {
  agent: { ENDPOINT: "endpointUrl", X402_ENDPOINT: "x402Endpoint" },
  listing: { ENDPOINT: "url", X402_ENDPOINT: "x402Endpoint" },
};

export const columnFor = (kind: TargetKind, field: TunnelField): string =>
  COLUMNS[kind][field];

export const TUNNEL_SELECT = {
  id: true,
  ownerId: true,
  cliSessionId: true,
  agentId: true,
  listingId: true,
  field: true,
  status: true,
  domain: true,
  tunnelUrl: true,
  previousValue: true,
  probeTokenHash: true,
  providerCredentialId: true,
  providerDomainId: true,
  leaseExpiresAt: true,
  expiresAt: true,
  activatedAt: true,
  closedAt: true,
  closeReason: true,
  cleanupAttempts: true,
  nextCleanupAt: true,
  provisionedAt: true,
  provisionSettledAt: true,
  createdAt: true,
} satisfies Prisma.TunnelSelect;

export type TunnelRow = Prisma.TunnelGetPayload<{
  select: typeof TUNNEL_SELECT;
}>;

export const kindOf = (row: Pick<TunnelRow, "agentId">): TargetKind =>
  row.agentId ? "agent" : "listing";

type Tx = Prisma.TransactionClient;

export const findSandboxTarget = async (
  ownerId: string,
  kind: TargetKind,
  slug: string,
): Promise<{ id: string; slug: string | null } | null> => {
  const where = {
    ownerId,
    environment: "SANDBOX" as const,
    slug,
    deletedAt: null,
  };
  return kind === "agent"
    ? prisma.agent.findFirst({ where, select: { id: true, slug: true } })
    : prisma.apiListing.findFirst({ where, select: { id: true, slug: true } });
};

export const reserveTunnel = (
  data: Prisma.TunnelUncheckedCreateInput,
  maxLive: number,
): Promise<TunnelRow | null> =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${QUOTA_LOCK}::int4, hashtext(${data.ownerId}))`;
    const live = await tx.tunnel.count({
      where: { ownerId: data.ownerId, OR: HOLDS_QUOTA },
    });
    if (live >= maxLive) {
      return null;
    }
    return tx.tunnel.create({ data, select: TUNNEL_SELECT });
  });

export const markProvisionSettled = (id: string, now: Date) =>
  prisma.tunnel.updateMany({
    where: { id, provisionSettledAt: null },
    data: { provisionSettledAt: now },
  });

export const recordProviderIds = (
  id: string,
  ids:
    | { providerDomainId: string }
    | { providerCredentialId: string; provisionedAt: Date },
  now: Date,
): Promise<TunnelStatus> =>
  prisma.$transaction(async (tx) => {
    const { status } = await tx.tunnel.update({
      where: { id },
      data: ids,
      select: { status: true },
    });
    if (TERMINAL_STATUSES.includes(status)) {
      await tx.tunnel.update({
        where: { id },
        data: { nextCleanupAt: now, cleanupAbandonedAt: null },
      });
    }
    return status;
  });

export const findTunnel = (id: string) =>
  prisma.tunnel.findUnique({ where: { id }, select: TUNNEL_SELECT });

export const findSessionTunnel = (
  id: string,
  ownerId: string,
  cliSessionId: string,
) =>
  prisma.tunnel.findFirst({
    where: { id, ownerId, cliSessionId },
    select: TUNNEL_SELECT,
  });

const lockTunnel = (tx: Tx, id: string) =>
  tx.$executeRaw`SELECT 1 FROM tunnels WHERE id = ${id} FOR UPDATE`;

const targetWhere = (row: TunnelRow) => ({
  id: (row.agentId ?? row.listingId) as string,
  environment: "SANDBOX" as const,
});

const readTarget = async (
  tx: Tx,
  row: TunnelRow,
): Promise<Record<string, string | null> | null> => {
  const column = columnFor(kindOf(row), row.field);
  const where = { ...targetWhere(row), deletedAt: null };
  const select = { [column]: true };
  return (
    row.agentId
      ? await tx.agent.findFirst({ where, select })
      : await tx.apiListing.findFirst({ where, select })
  ) as Record<string, string | null> | null;
};

const swapTarget = async (
  tx: Tx,
  row: TunnelRow,
  from: string | null,
  to: string | null,
  { live }: { live: boolean },
): Promise<number> => {
  const column = columnFor(kindOf(row), row.field);
  const where = {
    ...targetWhere(row),
    ...(live ? { deletedAt: null } : {}),
    [column]: from,
  };
  const data = { [column]: to };
  const { count } = row.agentId
    ? await tx.agent.updateMany({
        where: where as Prisma.AgentWhereInput,
        data: data as Prisma.AgentUpdateManyMutationInput,
      })
    : await tx.apiListing.updateMany({
        where: where as Prisma.ApiListingWhereInput,
        data: data as Prisma.ApiListingUpdateManyMutationInput,
      });
  return count;
};

export type Activation =
  | { ok: true; row: TunnelRow }
  | {
      ok: false;
      reason: "not_pending" | "expired" | "target_gone" | "target_changed";
    };

class ActivationAborted extends Error {
  constructor(readonly reason: "target_gone" | "target_changed") {
    super(reason);
  }
}

export const activateTunnel = async (
  row: TunnelRow,
  now: Date,
  leaseExpiresAt: Date,
): Promise<Activation> => {
  try {
    return await prisma.$transaction(async (tx): Promise<Activation> => {
      await lockTunnel(tx, row.id);
      const target = await readTarget(tx, row);
      if (!target) {
        return { ok: false, reason: "target_gone" };
      }
      const previousValue = target[columnFor(kindOf(row), row.field)] ?? null;

      const { count } = await tx.tunnel.updateMany({
        where: {
          id: row.id,
          status: "PENDING",
          expiresAt: { gt: now },
          leaseExpiresAt: { gt: now },
        },
        data: {
          status: "ACTIVE",
          activatedAt: now,
          leaseExpiresAt,
          previousValue,
        },
      });
      if (count === 0) {
        const current = await tx.tunnel.findUnique({
          where: { id: row.id },
          select: { status: true },
        });
        return {
          ok: false,
          reason: current?.status === "PENDING" ? "expired" : "not_pending",
        };
      }

      if (
        (await swapTarget(tx, row, previousValue, row.tunnelUrl, {
          live: true,
        })) !== 1
      ) {
        const stillThere = await readTarget(tx, row);
        throw new ActivationAborted(
          stillThere ? "target_changed" : "target_gone",
        );
      }
      const updated = await tx.tunnel.findUniqueOrThrow({
        where: { id: row.id },
        select: TUNNEL_SELECT,
      });
      return { ok: true, row: updated };
    });
  } catch (error) {
    if (error instanceof ActivationAborted) {
      return { ok: false, reason: error.reason };
    }
    throw error;
  }
};

export const extendLease = async (
  id: string,
  ownerId: string,
  cliSessionId: string,
  now: Date,
  leaseExpiresAt: Date,
): Promise<boolean> => {
  const { count } = await prisma.tunnel.updateMany({
    where: {
      id,
      ownerId,
      cliSessionId,
      status: { in: ["PENDING", "ACTIVE"] },
      expiresAt: { gt: now },
      leaseExpiresAt: { gt: now },
      NOT: TARGET_DELETED,
    },
    data: { leaseExpiresAt },
  });
  return count > 0;
};

export type BeginClose = "closing" | "already" | "missing" | "still_live";

const DUE_SELECT = {
  leaseExpiresAt: true,
  expiresAt: true,
  cliSessionId: true,
  cliSession: { select: { revokedAt: true, expiresAt: true } },
  agent: { select: { deletedAt: true } },
  listing: { select: { deletedAt: true } },
} satisfies Prisma.TunnelSelect;

export const dueReason = (
  row: Prisma.TunnelGetPayload<{ select: typeof DUE_SELECT }>,
  now: Date,
): CloseReason | null => {
  if (row.agent?.deletedAt || row.listing?.deletedAt) {
    return "target_deleted";
  }
  if (
    row.cliSessionId === null ||
    row.cliSession?.revokedAt ||
    (row.cliSession && row.cliSession.expiresAt <= now)
  ) {
    return "session_revoked";
  }
  if (row.leaseExpiresAt <= now || row.expiresAt <= now) {
    return "expired";
  }
  return null;
};

export const beginClose = (
  id: string,
  reason: CloseReason | "if_due",
  now: Date,
): Promise<BeginClose> =>
  prisma.$transaction(async (tx): Promise<BeginClose> => {
    await lockTunnel(tx, id);
    const row = await tx.tunnel.findUnique({
      where: { id },
      select: { ...TUNNEL_SELECT, ...DUE_SELECT },
    });
    if (!row) {
      return "missing";
    }
    if (row.status !== "PENDING" && row.status !== "ACTIVE") {
      return "already";
    }
    const closeReason = reason === "if_due" ? dueReason(row, now) : reason;
    if (!closeReason) {
      return "still_live";
    }

    const { count } = await tx.tunnel.updateMany({
      where: { id, status: row.status },
      data: {
        status: "CLOSING",
        closedAt: now,
        closeReason,
        nextCleanupAt: now,
        cleanupClaim: null,
      },
    });
    if (count === 0) {
      return "already";
    }

    if (row.status === "ACTIVE") {
      await swapTarget(tx, row, row.tunnelUrl, row.previousValue, {
        live: false,
      });
    }
    return "closing";
  });

export const claimCleanup = async (
  id: string,
  claim: string,
  now: Date,
  until: Date,
): Promise<boolean> => {
  const { count } = await prisma.tunnel.updateMany({
    where: {
      id,
      status: { in: CLEANABLE_STATUSES },
      nextCleanupAt: { lte: now },
    },
    data: { nextCleanupAt: until, cleanupClaim: claim },
  });
  return count > 0;
};

export const adoptProviderId = async (
  id: string,
  claim: string,
  ids: { providerCredentialId: string } | { providerDomainId: string },
): Promise<boolean> => {
  const [column, value] = Object.entries(ids)[0];
  const { count } = await prisma.tunnel.updateMany({
    where: { id, cleanupClaim: claim, [column]: null },
    data: { [column]: value },
  });
  return count > 0;
};

export const forgetProviderId = async (
  id: string,
  claim: string,
  ids: { providerCredentialId: string } | { providerDomainId: string },
): Promise<boolean> => {
  const [column, value] = Object.entries(ids)[0];
  const { count } = await prisma.tunnel.updateMany({
    where: { id, cleanupClaim: claim, [column]: value },
    data: { [column]: null },
  });
  return count > 0;
};

export const finishCleanup = async (
  id: string,
  claim: string,
  status: TunnelStatus,
  now: Date,
  { recheckAt, settled }: { recheckAt: Date | null; settled: boolean },
): Promise<"finished" | "owes_more" | "lost_claim"> => {
  const { count } = await prisma.tunnel.updateMany({
    where: {
      id,
      cleanupClaim: claim,
      providerCredentialId: null,
      providerDomainId: null,
    },
    data: {
      status,
      nextCleanupAt: recheckAt,
      cleanupClaim: null,
      cleanupAbandonedAt: null,
      lastError: null,
      ...(settled ? { provisionSettledAt: now } : {}),
    },
  });
  if (count > 0) {
    return "finished";
  }
  const rescheduled = await prisma.tunnel.updateMany({
    where: { id, cleanupClaim: claim },
    data: { nextCleanupAt: now, cleanupClaim: null },
  });
  return rescheduled.count > 0 ? "owes_more" : "lost_claim";
};

export const retryCleanupLater = async (
  id: string,
  claim: string,
  attempts: number,
  nextCleanupAt: Date,
  lastError: string,
): Promise<boolean> => {
  const { count } = await prisma.tunnel.updateMany({
    where: { id, cleanupClaim: claim },
    data: {
      cleanupAttempts: attempts,
      nextCleanupAt,
      lastError,
      cleanupClaim: null,
    },
  });
  return count > 0;
};

export const abandonCleanup = async (
  id: string,
  claim: string,
  attempts: number,
  lastError: string,
  now: Date,
): Promise<boolean> => {
  const { count } = await prisma.tunnel.updateMany({
    where: { id, cleanupClaim: claim },
    data: {
      status: "FAILED",
      cleanupAttempts: attempts,
      nextCleanupAt: null,
      cleanupClaim: null,
      cleanupAbandonedAt: now,
      lastError,
    },
  });
  return count > 0;
};

const finishedWhere = (closedBefore: Date): Prisma.TunnelWhereInput => ({
  status: { in: TERMINAL_STATUSES },
  providerCredentialId: null,
  providerDomainId: null,
  nextCleanupAt: null,
  cleanupAbandonedAt: null,
  cleanupClaim: null,
  closedAt: { lte: closedBefore },
  OR: [{ provisionedAt: { not: null } }, { provisionSettledAt: { not: null } }],
});

export const finishedTunnels = async (
  ids: string[],
  closedBefore: Date,
): Promise<Set<string>> =>
  new Set(
    (
      await prisma.tunnel.findMany({
        where: { id: { in: ids }, ...finishedWhere(closedBefore) },
        select: { id: true },
      })
    ).map((row) => row.id),
  );

export const adoptOrphans = async (
  id: string,
  ids: { providerCredentialId?: string; providerDomainId?: string },
  closedBefore: Date,
  now: Date,
): Promise<boolean> => {
  const { count } = await prisma.tunnel.updateMany({
    where: { id, ...finishedWhere(closedBefore) },
    data: {
      ...ids,
      nextCleanupAt: now,
      cleanupAttempts: 0,
      lastError: null,
    },
  });
  return count > 0;
};

export const abandonedCleanups = () =>
  prisma.tunnel.findMany({
    where: { cleanupAbandonedAt: { not: null } },
    select: {
      id: true,
      ownerId: true,
      domain: true,
      providerCredentialId: true,
      providerDomainId: true,
      cleanupAttempts: true,
      cleanupAbandonedAt: true,
      lastError: true,
    },
    orderBy: { cleanupAbandonedAt: "asc" },
  });

export const requeueAbandonedCleanups = async (
  now: Date,
  ids?: string[],
): Promise<number> => {
  const { count } = await prisma.tunnel.updateMany({
    where: {
      cleanupAbandonedAt: { not: null },
      ...(ids ? { id: { in: ids } } : {}),
    },
    data: {
      cleanupAttempts: 0,
      nextCleanupAt: now,
      cleanupAbandonedAt: null,
    },
  });
  return count;
};

const TARGET_DELETED: Prisma.TunnelWhereInput[] = [
  { agent: { is: { deletedAt: { not: null } } } },
  { listing: { is: { deletedAt: { not: null } } } },
];

export const dueToClose = (now: Date, take: number) =>
  prisma.tunnel.findMany({
    where: {
      status: { in: ["PENDING", "ACTIVE"] },
      OR: [
        { leaseExpiresAt: { lte: now } },
        { expiresAt: { lte: now } },
        { cliSessionId: null },
        { cliSession: { revokedAt: { not: null } } },
        { cliSession: { expiresAt: { lte: now } } },
        ...TARGET_DELETED,
      ],
    },
    select: { id: true },
    orderBy: { leaseExpiresAt: "asc" },
    take,
  });

export const dueForCleanup = (now: Date, take: number) =>
  prisma.tunnel.findMany({
    where: { status: { in: CLEANABLE_STATUSES }, nextCleanupAt: { lte: now } },
    select: { id: true },
    orderBy: { nextCleanupAt: "asc" },
    take,
  });

export const liveTunnelIds = async (
  where: Prisma.TunnelWhereInput,
): Promise<string[]> =>
  (
    await prisma.tunnel.findMany({
      where: { ...where, status: { in: ["PENDING", "ACTIVE"] } },
      select: { id: true },
    })
  ).map((row) => row.id);
