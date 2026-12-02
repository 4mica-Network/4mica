import {
  type PaymentNetwork,
  type Prisma,
  prisma,
  type SpendingPolicyScope,
} from "@4mica/db";
import { readUsage } from "@controllers/spend/usage";
import { optionalAmountText } from "@utils/amount";
import { fromUnits } from "@utils/units";

export const POLICY_SELECT = {
  id: true,
  name: true,
  scope: true,
  projectId: true,
  agentId: true,
  network: true,
  assetAddress: true,
  dailyLimit: true,
  monthlyLimit: true,
  alertThresholds: true,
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
}

export const toPolicy = (row: PolicyRow, usage: PolicyUsage | null) => ({
  id: row.id,
  name: row.name,
  scope: row.scope,
  agentId: row.agentId,
  network: row.network,
  assetAddress: row.assetAddress,
  dailyLimit: optionalAmountText(row.dailyLimit),
  monthlyLimit: optionalAmountText(row.monthlyLimit),
  alertThresholds: row.alertThresholds,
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
      group,
      now,
    );
    for (const row of group) {
      const spent = usage(row);
      result.set(row.id, {
        asset: { network, assetAddress: row.assetAddress },
        spentToday: fromUnits(spent.day),
        spentThisMonth: fromUnits(spent.month),
      });
    }
  }
  return result;
};

export interface ListPoliciesFilter {
  scope?: SpendingPolicyScope;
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
  return db.spendingPolicy.create({ data, select: POLICY_SELECT });
};

export const updatePolicy = async (
  orgId: string,
  id: string,
  data: Prisma.SpendingPolicyUncheckedUpdateManyInput,
  db: Db = prisma,
) => {
  const { count } = await db.spendingPolicy.updateMany({
    where: { id, organizationId: orgId, deletedAt: null },
    data,
  });
  return count > 0 ? findPolicy(orgId, id, db) : null;
};

export const deletePolicy = async (
  orgId: string,
  id: string,
  db: Db = prisma,
) => {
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

export const findAgentTarget = (orgId: string, userId: string, id: string) =>
  prisma.agent.findFirst({
    where: { id, organizationId: orgId, deletedAt: null },
    select: {
      id: true,
      projectId: true,
      project: { select: visibility(userId) },
    },
  });
