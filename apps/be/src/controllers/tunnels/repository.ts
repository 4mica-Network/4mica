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

export const countLiveTunnels = (ownerId: string) =>
  prisma.tunnel.count({
    where: { ownerId, status: { in: LIVE_STATUSES } },
  });

export const insertTunnel = (data: Prisma.TunnelUncheckedCreateInput) =>
  prisma.tunnel.create({ data, select: TUNNEL_SELECT });

export const recordProvision = (
  id: string,
  ids: { providerCredentialId: string; providerDomainId: string },
) =>
  prisma.tunnel.update({
    where: { id },
    data: ids,
    select: TUNNEL_SELECT,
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

const readTarget = async (
  tx: Tx,
  row: TunnelRow,
): Promise<Record<string, string | null> | null> => {
  const column = columnFor(kindOf(row), row.field);
  const where = {
    id: (row.agentId ?? row.listingId) as string,
    environment: "SANDBOX" as const,
    deletedAt: null,
  };
  const select = { [column]: true };
  return (
    row.agentId
      ? await tx.agent.findFirst({ where, select })
      : await tx.apiListing.findFirst({ where, select })
  ) as Record<string, string | null> | null;
};

const writeTarget = async (
  tx: Tx,
  row: TunnelRow,
  from: string | null | undefined,
  to: string | null,
): Promise<number> => {
  const column = columnFor(kindOf(row), row.field);
  const where = {
    id: (row.agentId ?? row.listingId) as string,
    environment: "SANDBOX" as const,
    ...(from === undefined ? {} : { [column]: from }),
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
  | { ok: false; reason: "not_pending" | "expired" | "target_gone" };

export const activateTunnel = (
  row: TunnelRow,
  now: Date,
  leaseExpiresAt: Date,
): Promise<Activation> =>
  prisma.$transaction(async (tx) => {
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

    await writeTarget(tx, row, undefined, row.tunnelUrl);
    const updated = await tx.tunnel.findUniqueOrThrow({
      where: { id: row.id },
      select: TUNNEL_SELECT,
    });
    return { ok: true, row: updated };
  });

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

export const beginClose = (
  id: string,
  reason: CloseReason,
  now: Date,
): Promise<"closing" | "already" | "missing"> =>
  prisma.$transaction(async (tx) => {
    const row = await tx.tunnel.findUnique({
      where: { id },
      select: TUNNEL_SELECT,
    });
    if (!row) {
      return "missing";
    }
    if (row.status !== "PENDING" && row.status !== "ACTIVE") {
      return "already";
    }

    const { count } = await tx.tunnel.updateMany({
      where: { id, status: row.status },
      data: {
        status: "CLOSING",
        closedAt: now,
        closeReason: reason,
        nextCleanupAt: now,
      },
    });
    if (count === 0) {
      return "already";
    }

    if (row.status === "ACTIVE") {
      await writeTarget(tx, row, row.tunnelUrl, row.previousValue);
    }
    return "closing";
  });

export const claimCleanup = async (
  id: string,
  now: Date,
  until: Date,
): Promise<boolean> => {
  const { count } = await prisma.tunnel.updateMany({
    where: { id, status: "CLOSING", nextCleanupAt: { lte: now } },
    data: { nextCleanupAt: until },
  });
  return count > 0;
};

export const finishCleanup = (
  id: string,
  status: TunnelStatus,
  lastError: string | null = null,
) =>
  prisma.tunnel.updateMany({
    where: { id, status: "CLOSING" },
    data: { status, nextCleanupAt: null, lastError },
  });

export const retryCleanupLater = (
  id: string,
  attempts: number,
  nextCleanupAt: Date,
  lastError: string,
) =>
  prisma.tunnel.updateMany({
    where: { id, status: "CLOSING" },
    data: { cleanupAttempts: attempts, nextCleanupAt, lastError },
  });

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
    select: {
      id: true,
      cliSessionId: true,
      agent: { select: { deletedAt: true } },
      listing: { select: { deletedAt: true } },
      cliSession: { select: { revokedAt: true, expiresAt: true } },
    },
    orderBy: { leaseExpiresAt: "asc" },
    take,
  });

export const dueForCleanup = (now: Date, take: number) =>
  prisma.tunnel.findMany({
    where: { status: "CLOSING", nextCleanupAt: { lte: now } },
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
