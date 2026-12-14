import { type Prisma, prisma } from "@4mica/db";
import type { UpdateGovernanceInput } from "./schema";

type Tx = Prisma.TransactionClient;

const GOVERNANCE_DEFAULTS = {
  financeRecipientIds: [] as string[],
  auditRetentionDays: null as number | null,
};

const GOVERNANCE_SELECT = {
  financeRecipientIds: true,
  auditRetentionDays: true,
} as const;

export const getGovernance = async (orgId: string) =>
  (await prisma.governanceSettings.findUnique({
    where: { organizationId: orgId },
    select: GOVERNANCE_SELECT,
  })) ?? GOVERNANCE_DEFAULTS;

export const nonMembers = async (
  orgId: string,
  userIds: string[],
): Promise<string[]> => {
  if (userIds.length === 0) {
    return [];
  }
  const rows = await prisma.membership.findMany({
    where: { organizationId: orgId, userId: { in: userIds } },
    select: { userId: true },
  });
  const members = new Set(rows.map((row) => row.userId));
  return userIds.filter((id) => !members.has(id));
};

export const saveGovernance = (
  orgId: string,
  input: UpdateGovernanceInput,
  tx: Tx,
) =>
  tx.governanceSettings.upsert({
    where: { organizationId: orgId },
    create: { ...GOVERNANCE_DEFAULTS, ...input, organizationId: orgId },
    update: input,
    select: GOVERNANCE_SELECT,
  });
