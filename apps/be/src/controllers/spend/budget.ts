import type { PaymentNetwork, Prisma } from "@4mica/db";
import { findPaymentAsset, PAYMENT_NETWORKS } from "@4mica/rules";
import type { AlertInput } from "@controllers/finance-alerts/repository";
import { optionalAmountText } from "@utils/amount";
import { fromUnits, toUnits } from "@utils/units";
import type { UsageSource, UsageSubject } from "./usage";

type Db = Prisma.TransactionClient;

export interface BudgetPolicy extends UsageSubject {
  id: string;
  name: string;
  assetAddress: string | null;
  dailyLimit: bigint | null;
  monthlyLimit: bigint | null;
  alertThresholds: number[];
}

const BUDGET_POLICY_SELECT = {
  id: true,
  name: true,
  scope: true,
  agentId: true,
  network: true,
  assetAddress: true,
  dailyLimit: true,
  monthlyLimit: true,
  alertThresholds: true,
} satisfies Prisma.SpendingPolicySelect;

const unitsOrNull = (value: Prisma.Decimal | null): bigint | null => {
  const text = optionalAmountText(value);
  return text === null ? null : toUnits(text);
};

export const loadPolicies = async (
  db: Pick<Db, "spendingPolicy">,
  orgId: string,
  network: PaymentNetwork,
  assetAddress: string | null,
): Promise<BudgetPolicy[]> =>
  (
    await db.spendingPolicy.findMany({
      where: {
        organizationId: orgId,
        deletedAt: null,
        enabled: true,
        network,
        assetAddress,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: BUDGET_POLICY_SELECT,
    })
  ).map((row) => ({
    ...row,
    dailyLimit: unitsOrNull(row.dailyLimit),
    monthlyLimit: unitsOrNull(row.monthlyLimit),
  }));

export const lockSpend = (
  tx: Db,
  orgId: string,
  network: PaymentNetwork,
  assetAddress: string | null,
) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`spend:${orgId}:${network}:${assetAddress ?? "native"}`}, 0))`;

export interface BudgetCrossing {
  policy: BudgetPolicy;
  window: "daily" | "monthly";
  period: string;
  percent: number;
  used: bigint;
  limit: bigint;
}

export const budgetCrossings = (
  policies: BudgetPolicy[],
  usage: UsageSource,
  now: Date,
): BudgetCrossing[] => {
  const iso = now.toISOString();
  const periods = { daily: iso.slice(0, 10), monthly: iso.slice(0, 7) };
  const crossings: BudgetCrossing[] = [];

  for (const policy of policies) {
    if (policy.network === null || policy.alertThresholds.length === 0) {
      continue;
    }
    const used = usage(policy);
    const windows = [
      { window: "daily" as const, limit: policy.dailyLimit, used: used.day },
      {
        window: "monthly" as const,
        limit: policy.monthlyLimit,
        used: used.month,
      },
    ];
    for (const { window, limit, used: spent } of windows) {
      if (limit === null || limit <= 0n) {
        continue;
      }
      for (const percent of [...new Set(policy.alertThresholds)].sort(
        (a, b) => a - b,
      )) {
        if (spent * 100n >= limit * BigInt(percent)) {
          crossings.push({
            policy,
            window,
            period: periods[window],
            percent,
            used: spent,
            limit,
          });
        }
      }
    }
  }

  return crossings;
};

const assetSymbol = (network: PaymentNetwork, assetAddress: string | null) =>
  findPaymentAsset(network, assetAddress)?.symbol ??
  (assetAddress
    ? `${assetAddress.slice(0, 6)}…${assetAddress.slice(-4)}`
    : PAYMENT_NETWORKS[network].currency.symbol);

export const budgetAlerts = (
  orgId: string,
  crossings: BudgetCrossing[],
): AlertInput[] =>
  crossings.map((crossing) => {
    const { policy } = crossing;
    const network = policy.network as PaymentNetwork;
    const label = crossing.window === "daily" ? "Daily" : "Monthly";
    const symbol = assetSymbol(network, policy.assetAddress);
    return {
      orgId,
      kind: "BUDGET_THRESHOLD",
      policyId: policy.id,
      title: `${label} budget ${crossing.percent}% used: ${policy.name}`,
      dedupeKey: `budget:${policy.id}:${crossing.window}:${crossing.period}:${crossing.percent}`,
      detail: {
        window: crossing.window,
        period: crossing.period,
        percent: crossing.percent,
        used: fromUnits(crossing.used),
        limit: fromUnits(crossing.limit),
        network,
        assetAddress: policy.assetAddress,
        lines: [
          `Policy: ${policy.name}`,
          `${label === "Daily" ? "Spent today" : "Spent this month"}: ${fromUnits(crossing.used)} of ${fromUnits(crossing.limit)} ${symbol} on ${PAYMENT_NETWORKS[network].label}`,
        ],
      },
    };
  });
