import {
  type PaymentNetwork,
  type Prisma,
  prisma,
  type SpendingPolicyMode,
  type SpendingPolicyScope,
} from "@4mica/db";
import {
  ENGINE_POLICY_SELECT,
  lockPolicyChanges,
  toEnginePolicy,
} from "@controllers/spend/repository";
import { readUsage } from "@controllers/spend/usage";
import { optionalAmountText } from "@utils/amount";
import { fromUnits } from "@utils/units";

export const POLICY_SELECT = {
  ...ENGINE_POLICY_SELECT,
  enabled: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { id: true, name: true } },
} satisfies Prisma.SpendingPolicySelect;

export type PolicyRow = Prisma.SpendingPolicyGetPayload<{
  select: typeof POLICY_SELECT;
}>;

export interface PolicyUsage {
  asset: { network: PaymentNetwork; assetAddress: string | null };
  spentToday: string;
  spentThisMonth: string;
  reserved: string;
}

export const toPolicy = (row: PolicyRow, usage: PolicyUsage | null) => ({
  id: row.id,
  name: row.name,
  scope: row.scope,
  projectId: row.projectId,
  agentId: row.agentId,
  apiKeyId: row.apiKeyId,
  mode: row.mode,
  network: row.network,
  assetAddress: row.assetAddress,
  perPaymentLimit: optionalAmountText(row.perPaymentLimit),
  dailyLimit: optionalAmountText(row.dailyLimit),
  monthlyLimit: optionalAmountText(row.monthlyLimit),
  approvalThreshold: optionalAmountText(row.approvalThreshold),
  approvalsRequired: row.approvalsRequired,
  allowedRecipients: row.allowedRecipients,
  alertThresholds: row.alertThresholds,
  frozen: row.frozenAt !== null,
  frozenAt: row.frozenAt?.toISOString() ?? null,
  enabled: row.enabled,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  createdBy: row.createdBy,
  usage,
});

export const usageForPolicies = async (
  orgId: string,
  rows: PolicyRow[],
  now: Date = new Date(),
): Promise<Map<string, PolicyUsage>> => {
  const groups = new Map<string, PolicyRow[]>();
  for (const row of rows) {
    if (row.network === null) {
      continue;
    }
    const key = `${row.network}:${row.assetAddress ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  const result = new Map<string, PolicyUsage>();
  for (const group of groups.values()) {
    const first = group[0] as PolicyRow;
    const network = first.network as PaymentNetwork;
    const usage = await readUsage(
      prisma,
      orgId,
      network,
      first.assetAddress,
      group.map(toEnginePolicy),
      now,
    );
    for (const row of group) {
      const spent = usage(toEnginePolicy(row));
      result.set(row.id, {
        asset: { network, assetAddress: row.assetAddress },
        spentToday: fromUnits(spent.day),
        spentThisMonth: fromUnits(spent.month),
        reserved: fromUnits(spent.reserved),
      });
    }
  }
  return result;
};

export interface ListPoliciesFilter {
  scope?: SpendingPolicyScope;
  projectId?: string;
  mode?: SpendingPolicyMode;
}

export const listPolicies = async (
  orgId: string,
  filter: ListPoliciesFilter,
  page: { page: number; limit: number },
) => {
  const where = {
    organizationId: orgId,
    deletedAt: null,
    ...(filter.scope ? { scope: filter.scope } : {}),
    ...(filter.projectId ? { projectId: filter.projectId } : {}),
    ...(filter.mode ? { mode: filter.mode } : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.spendingPolicy.findMany({
      where,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      skip: (page.page - 1) * page.limit,
      take: page.limit,
      select: POLICY_SELECT,
    }),
    prisma.spendingPolicy.count({ where }),
  ]);
  return { rows, total };
};

type Db = Prisma.TransactionClient;

export const findPolicy = (orgId: string, id: string, db: Db = prisma) =>
  db.spendingPolicy.findFirst({
    where: { id, organizationId: orgId, deletedAt: null },
    select: POLICY_SELECT,
  });

export const createPolicy = async (
  data: Prisma.SpendingPolicyUncheckedCreateInput,
  db: Db = prisma,
) => {
  await lockPolicyChanges(db, data.organizationId);
  return db.spendingPolicy.create({ data, select: POLICY_SELECT });
};

export const updatePolicy = async (
  orgId: string,
  id: string,
  data: Prisma.SpendingPolicyUncheckedUpdateManyInput,
  where: Prisma.SpendingPolicyWhereInput = {},
  db: Db = prisma,
) => {
  await lockPolicyChanges(db, orgId);
  const { count } = await db.spendingPolicy.updateMany({
    where: { id, organizationId: orgId, deletedAt: null, ...where },
    data,
  });
  return count > 0 ? findPolicy(orgId, id, db) : null;
};

export const deletePolicy = async (
  orgId: string,
  id: string,
  db: Db = prisma,
) => {
  await lockPolicyChanges(db, orgId);
  const { count } = await db.spendingPolicy.updateMany({
    where: { id, organizationId: orgId, deletedAt: null },
    data: { deletedAt: new Date() },
  });
  return count > 0;
};

const visibility = (userId: string) => ({
  restricted: true,
  members: { where: { userId }, select: { role: true } },
});

export const findProjectTarget = (orgId: string, userId: string, id: string) =>
  prisma.project.findFirst({
    where: { id, organizationId: orgId, deletedAt: null },
    select: { id: true, ...visibility(userId) },
  });

export const findAgentTarget = (orgId: string, userId: string, id: string) =>
  prisma.agent.findFirst({
    where: { id, organizationId: orgId, deletedAt: null },
    select: {
      id: true,
      projectId: true,
      project: { select: visibility(userId) },
    },
  });

export const findApiKeyTarget = (orgId: string, userId: string, id: string) =>
  prisma.apiKey.findFirst({
    where: { id, organizationId: orgId, revokedAt: null },
    select: {
      id: true,
      projectId: true,
      project: { select: visibility(userId) },
    },
  });
