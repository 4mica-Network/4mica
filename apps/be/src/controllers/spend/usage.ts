import type {
  PaymentNetwork,
  Prisma,
  SpendUsagePeriod,
  SpendUsageScope,
} from "@4mica/db";
import { fromUnits, toUnits } from "@utils/units";

type Db = Prisma.TransactionClient;

export const assetKeyOf = (assetAddress: string | null): string =>
  assetAddress ?? "native";

export const dayStartOf = (at: Date) =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));

export const monthStartOf = (at: Date) =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));

export interface Usage {
  day: bigint;
  month: bigint;
}

export interface UsageSubject {
  scope: "ORGANIZATION" | "AGENT";
  agentId: string | null;
  network: PaymentNetwork | null;
}

export type UsageSource = (subject: UsageSubject) => Usage;

interface Entry {
  scope: SpendUsageScope;
  scopeId: string;
  at: Date;
  amount: bigint;
}

interface CounterDelta {
  scope: SpendUsageScope;
  scopeId: string;
  period: SpendUsagePeriod;
  periodStart: Date;
  amount: bigint;
}

const paymentEntries = (
  orgId: string,
  payerAddress: string,
  amount: bigint,
  at: Date,
): Entry[] => [
  { scope: "ORGANIZATION", scopeId: orgId, at, amount },
  { scope: "PAYER", scopeId: payerAddress, at, amount },
];

const deltasOf = (minus: Entry[], plus: Entry[]): CounterDelta[] => {
  const merged = new Map<string, CounterDelta>();
  const add = (entry: Entry, sign: bigint) => {
    for (const [period, periodStart] of [
      ["DAY", dayStartOf(entry.at)],
      ["MONTH", monthStartOf(entry.at)],
    ] as const) {
      const key = `${entry.scope}|${entry.scopeId}|${period}|${periodStart.getTime()}`;
      const current = merged.get(key) ?? {
        scope: entry.scope,
        scopeId: entry.scopeId,
        period,
        periodStart,
        amount: 0n,
      };
      current.amount += sign * entry.amount;
      merged.set(key, current);
    }
  };
  for (const entry of minus) {
    add(entry, -1n);
  }
  for (const entry of plus) {
    add(entry, 1n);
  }
  return [...merged.values()].filter((delta) => delta.amount !== 0n);
};

const applyDeltas = async (
  db: Pick<Db, "spendUsageCounter">,
  orgId: string,
  network: PaymentNetwork,
  assetKey: string,
  deltas: CounterDelta[],
) => {
  for (const delta of deltas) {
    const key = {
      organizationId: orgId,
      scope: delta.scope,
      scopeId: delta.scopeId,
      network,
      assetKey,
      period: delta.period,
      periodStart: delta.periodStart,
    };
    await db.spendUsageCounter.upsert({
      where: {
        organizationId_scope_scopeId_network_assetKey_period_periodStart: key,
      },
      create: { ...key, amount: fromUnits(delta.amount) },
      update: { amount: { increment: fromUnits(delta.amount) } },
      select: { scope: true },
    });
  }
};

export const recountPayment = async (
  db: Pick<
    Db,
    "spendUsageCounter" | "spendUsagePayment" | "payment" | "wallet"
  >,
  orgId: string,
  identity: {
    network: PaymentNetwork;
    assetAddress: string | null;
    payerAddress: string;
    reqId: string;
  },
): Promise<void> => {
  const assetKey = assetKeyOf(identity.assetAddress);
  const owned = await db.wallet.findFirst({
    where: {
      organizationId: orgId,
      address: identity.payerAddress,
      network: identity.network,
    },
    select: { id: true },
  });
  const counted = owned
    ? await db.payment.findFirst({
        where: {
          reqId: identity.reqId,
          network: identity.network,
          assetAddress: identity.assetAddress,
          payerAddress: identity.payerAddress,
          status: { not: "FAILED" },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, amount: true, createdAt: true },
      })
    : null;

  const key = {
    organizationId: orgId,
    network: identity.network,
    assetKey,
    payerAddress: identity.payerAddress,
    reqId: identity.reqId,
  };
  const where = {
    organizationId_network_assetKey_payerAddress_reqId: key,
  };
  const existing = await db.spendUsagePayment.findUnique({
    where,
    select: { paymentId: true, amount: true, countedAt: true },
  });
  if (
    existing &&
    counted &&
    existing.paymentId === counted.id &&
    toUnits(existing.amount) === toUnits(counted.amount) &&
    existing.countedAt.getTime() === counted.createdAt.getTime()
  ) {
    return;
  }
  if (!existing && !counted) {
    return;
  }

  await applyDeltas(
    db,
    orgId,
    identity.network,
    assetKey,
    deltasOf(
      existing
        ? paymentEntries(
            orgId,
            identity.payerAddress,
            toUnits(existing.amount),
            existing.countedAt,
          )
        : [],
      counted
        ? paymentEntries(
            orgId,
            identity.payerAddress,
            toUnits(counted.amount),
            counted.createdAt,
          )
        : [],
    ),
  );

  if (!counted) {
    await db.spendUsagePayment.deleteMany({ where: key });
    return;
  }
  const values = {
    paymentId: counted.id,
    amount: fromUnits(toUnits(counted.amount)),
    countedAt: counted.createdAt,
  };
  await db.spendUsagePayment.upsert({
    where,
    create: { ...key, ...values },
    update: values,
    select: { paymentId: true },
  });
};

type ScopeKey = ["ORGANIZATION" | "PAYER", string];

const scopeKey = ([scope, scopeId]: ScopeKey) => `${scope}|${scopeId}`;

export const readUsage = async (
  db: Pick<Db, "spendUsageCounter" | "agent">,
  orgId: string,
  network: PaymentNetwork,
  assetAddress: string | null,
  subjects: UsageSubject[],
  now: Date,
): Promise<UsageSource> => {
  const empty: Usage = { day: 0n, month: 0n };
  const counted = subjects.filter((subject) => subject.network !== null);
  if (counted.length === 0) {
    return () => empty;
  }
  const dayStart = dayStartOf(now);
  const monthStart = monthStartOf(now);
  const agentIds = [
    ...new Set(
      counted.flatMap((subject) =>
        subject.scope === "AGENT" && subject.agentId ? [subject.agentId] : [],
      ),
    ),
  ];
  const agents =
    agentIds.length > 0
      ? await db.agent.findMany({
          where: { id: { in: agentIds }, organizationId: orgId },
          select: {
            id: true,
            payerWallet: { select: { address: true, network: true } },
          },
        })
      : [];
  const walletOf = new Map(
    agents.map((agent) => [
      agent.id,
      agent.payerWallet?.network === network ? agent.payerWallet.address : null,
    ]),
  );
  const keyOf = (subject: UsageSubject): ScopeKey | null => {
    if (subject.scope === "ORGANIZATION") {
      return ["ORGANIZATION", orgId];
    }
    const wallet = subject.agentId ? walletOf.get(subject.agentId) : null;
    return wallet ? ["PAYER", wallet] : null;
  };
  const wanted = new Map<string, ScopeKey>();
  for (const subject of counted) {
    const key = keyOf(subject);
    if (key) {
      wanted.set(scopeKey(key), key);
    }
  }
  if (wanted.size === 0) {
    return () => empty;
  }

  const rows = await db.spendUsageCounter.findMany({
    where: {
      organizationId: orgId,
      network,
      assetKey: assetKeyOf(assetAddress),
      periodStart: { in: [dayStart, monthStart] },
      OR: [...wanted.values()].map(([scope, scopeId]) => ({ scope, scopeId })),
    },
    select: {
      scope: true,
      scopeId: true,
      period: true,
      periodStart: true,
      amount: true,
    },
  });

  const totals = new Map<string, Usage>();
  for (const row of rows) {
    const id = `${row.scope}|${row.scopeId}`;
    const total = totals.get(id) ?? { day: 0n, month: 0n };
    if (
      row.period === "DAY" &&
      row.periodStart.getTime() === dayStart.getTime()
    ) {
      total.day += toUnits(row.amount);
    }
    if (
      row.period === "MONTH" &&
      row.periodStart.getTime() === monthStart.getTime()
    ) {
      total.month += toUnits(row.amount);
    }
    totals.set(id, total);
  }

  return (subject) => {
    const key = keyOf(subject);
    return (key && totals.get(scopeKey(key))) || empty;
  };
};
