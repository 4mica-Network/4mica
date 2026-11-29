import type {
  PaymentNetwork,
  Prisma,
  SpendAuthorizationStatus,
  SpendUsagePeriod,
  SpendUsageScope,
} from "@4mica/db";
import { fromUnits, toUnits } from "@utils/units";
import type { EnginePolicy, Usage, UsageSource } from "./engine";
import { coversPayment, MATCH_PAYMENT_SELECT } from "./matching";

type Db = Prisma.TransactionClient;
type Amount = Prisma.Decimal | string;

export const HOLDING_STATUSES: SpendAuthorizationStatus[] = [
  "RESERVED",
  "PENDING_APPROVAL",
  "CONSUMED",
];

const LIVE_STATUSES: SpendAuthorizationStatus[] = [
  "RESERVED",
  "PENDING_APPROVAL",
];

export const assetKeyOf = (assetAddress: string | null): string =>
  assetAddress ?? "native";

export const dayStartOf = (at: Date) =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));

export const monthStartOf = (at: Date) =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));

const nextMonthOf = (at: Date) =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));

export interface CountedAuthorization {
  organizationId: string;
  projectId: string;
  agentId: string | null;
  apiKeyId: string | null;
  issuedByKeyId: string | null;
  network: PaymentNetwork;
  assetAddress: string | null;
  payerAddress: string;
  recipientAddress: string;
  reqId: string | null;
  amount: Amount;
  authorizedAmount: Amount | null;
  paymentId: string | null;
  status: SpendAuthorizationStatus;
  committedAt: Date;
}

export const COUNTED_SELECT = {
  id: true,
  organizationId: true,
  projectId: true,
  agentId: true,
  apiKeyId: true,
  issuedByKeyId: true,
  network: true,
  assetAddress: true,
  payerAddress: true,
  recipientAddress: true,
  reqId: true,
  amount: true,
  authorizedAmount: true,
  paymentId: true,
  status: true,
  committedAt: true,
} satisfies Prisma.SpendAuthorizationSelect;

interface Entry {
  scope: SpendUsageScope;
  scopeId: string;
  at: Date;
  amount: bigint;
  reserved: bigint;
}

export const authorizationEntries = (row: CountedAuthorization): Entry[] => {
  if (!HOLDING_STATUSES.includes(row.status)) {
    return [];
  }
  const amount = toUnits(row.amount);
  const reserved = row.status === "CONSUMED" ? 0n : amount;
  const scopes: [SpendUsageScope, string | null][] = [
    ["ORGANIZATION", row.organizationId],
    ["PROJECT", row.projectId],
    ["AGENT", row.agentId],
    ["API_KEY", row.issuedByKeyId ?? row.apiKeyId],
  ];
  return scopes.flatMap(([scope, scopeId]) =>
    scopeId === null
      ? []
      : [{ scope, scopeId, at: row.committedAt, amount, reserved }],
  );
};

const paymentEntries = (
  orgId: string,
  payerAddress: string,
  amount: bigint,
  at: Date,
): Entry[] => [
  { scope: "ORGANIZATION", scopeId: orgId, at, amount, reserved: 0n },
  { scope: "PAYER", scopeId: payerAddress, at, amount, reserved: 0n },
];

interface CounterDelta {
  scope: SpendUsageScope;
  scopeId: string;
  period: SpendUsagePeriod;
  periodStart: Date;
  amount: bigint;
  reserved: bigint;
}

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
        reserved: 0n,
      };
      current.amount += sign * entry.amount;
      current.reserved += sign * entry.reserved;
      merged.set(key, current);
    }
  };
  for (const entry of minus) {
    add(entry, -1n);
  }
  for (const entry of plus) {
    add(entry, 1n);
  }
  return [...merged.values()].filter(
    (delta) => delta.amount !== 0n || delta.reserved !== 0n,
  );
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
      create: {
        ...key,
        amount: fromUnits(delta.amount),
        reserved: fromUnits(delta.reserved),
      },
      update: {
        amount: { increment: fromUnits(delta.amount) },
        reserved: { increment: fromUnits(delta.reserved) },
      },
      select: { scope: true },
    });
  }
};

type CounterDb = Pick<
  Db,
  | "spendUsageCounter"
  | "spendUsagePayment"
  | "spendAuthorization"
  | "payment"
  | "wallet"
>;

export const recountPayment = async (
  db: CounterDb,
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
  const payments = owned
    ? await db.payment.findMany({
        where: {
          reqId: identity.reqId,
          network: identity.network,
          assetAddress: identity.assetAddress,
          payerAddress: identity.payerAddress,
          status: { not: "FAILED" },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { ...MATCH_PAYMENT_SELECT, createdAt: true },
      })
    : [];
  const holders =
    payments.length > 0
      ? await db.spendAuthorization.findMany({
          where: {
            organizationId: orgId,
            reqId: identity.reqId,
            network: identity.network,
            assetAddress: identity.assetAddress,
            payerAddress: identity.payerAddress,
            status: { in: HOLDING_STATUSES },
          },
          select: COUNTED_SELECT,
        })
      : [];
  const counted =
    payments.find(
      (payment) => !holders.some((holder) => coversPayment(holder, payment)),
    ) ?? null;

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

const coverageChanged = (
  before: CountedAuthorization | null,
  after: CountedAuthorization | null,
) =>
  before?.status !== after?.status ||
  before?.paymentId !== after?.paymentId ||
  before?.reqId !== after?.reqId ||
  before === null ||
  after === null ||
  toUnits(before.amount) !== toUnits(after.amount);

export const syncAuthorization = async (
  db: CounterDb,
  before: CountedAuthorization | null,
  after: CountedAuthorization | null,
): Promise<void> => {
  const row = after ?? before;
  if (!row) {
    return;
  }
  await applyDeltas(
    db,
    row.organizationId,
    row.network,
    assetKeyOf(row.assetAddress),
    deltasOf(
      before ? authorizationEntries(before) : [],
      after ? authorizationEntries(after) : [],
    ),
  );
  if (!coverageChanged(before, after)) {
    return;
  }
  const identities = new Map<string, { payerAddress: string; reqId: string }>();
  for (const entry of [before, after]) {
    if (entry?.reqId) {
      identities.set(`${entry.payerAddress}|${entry.reqId}`, {
        payerAddress: entry.payerAddress,
        reqId: entry.reqId,
      });
    }
  }
  for (const identity of identities.values()) {
    await recountPayment(db, row.organizationId, {
      network: row.network,
      assetAddress: row.assetAddress,
      ...identity,
    });
  }
};

type ScopeKey = [SpendUsageScope, string];

const scopeKey = ([scope, scopeId]: ScopeKey) => `${scope}|${scopeId}`;

export const readUsage = async (
  db: Pick<Db, "spendUsageCounter" | "spendAuthorization" | "agent">,
  orgId: string,
  network: PaymentNetwork,
  assetAddress: string | null,
  policies: EnginePolicy[],
  now: Date,
  exclude: CountedAuthorization | null = null,
): Promise<UsageSource> => {
  const empty: Usage = { day: 0n, month: 0n, reserved: 0n };
  const counted = policies.filter((policy) => policy.network !== null);
  if (counted.length === 0) {
    return () => empty;
  }
  const dayStart = dayStartOf(now);
  const monthStart = monthStartOf(now);
  const agentIds = [
    ...new Set(
      counted.flatMap((policy) =>
        policy.scope === "AGENT" && policy.agentId ? [policy.agentId] : [],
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
  const keysOf = (policy: EnginePolicy): ScopeKey[] => {
    switch (policy.scope) {
      case "ORGANIZATION":
        return [["ORGANIZATION", orgId]];
      case "PROJECT":
        return policy.projectId ? [["PROJECT", policy.projectId]] : [];
      case "API_KEY":
        return policy.apiKeyId ? [["API_KEY", policy.apiKeyId]] : [];
      case "AGENT": {
        if (!policy.agentId) {
          return [];
        }
        const wallet = walletOf.get(policy.agentId) ?? null;
        return [
          ["AGENT", policy.agentId],
          ...(wallet ? [["PAYER", wallet] as ScopeKey] : []),
        ];
      }
    }
  };
  const wanted = new Map<string, ScopeKey>();
  for (const policy of counted) {
    for (const key of keysOf(policy)) {
      wanted.set(scopeKey(key), key);
    }
  }
  if (wanted.size === 0) {
    return () => empty;
  }

  const [rows, stale] = await Promise.all([
    db.spendUsageCounter.findMany({
      where: {
        organizationId: orgId,
        network,
        assetKey: assetKeyOf(assetAddress),
        periodStart: { in: [dayStart, monthStart] },
        OR: [...wanted.values()].map(([scope, scopeId]) => ({
          scope,
          scopeId,
        })),
      },
      select: {
        scope: true,
        scopeId: true,
        period: true,
        periodStart: true,
        amount: true,
        reserved: true,
      },
    }),
    db.spendAuthorization.findMany({
      where: {
        organizationId: orgId,
        network,
        assetAddress,
        status: { in: LIVE_STATUSES },
        expiresAt: { lte: now },
        committedAt: { gte: monthStart, lt: nextMonthOf(now) },
      },
      select: COUNTED_SELECT,
    }),
  ]);

  const totals = new Map<string, Usage>();
  const totalOf = (key: string) => {
    const found = totals.get(key) ?? { day: 0n, month: 0n, reserved: 0n };
    totals.set(key, found);
    return found;
  };
  for (const row of rows) {
    const total = totalOf(`${row.scope}|${row.scopeId}`);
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
      total.reserved += toUnits(row.reserved);
    }
  }
  const removed = [...stale, ...(exclude ? [exclude] : [])];
  const seen = new Set<string>();
  for (const row of removed) {
    const id = (row as { id?: string }).id ?? "";
    if (id && seen.has(id)) {
      continue;
    }
    seen.add(id);
    for (const entry of authorizationEntries(row)) {
      const total = totalOf(`${entry.scope}|${entry.scopeId}`);
      if (entry.at >= monthStart && entry.at < nextMonthOf(now)) {
        total.month -= entry.amount;
        total.reserved -= entry.reserved;
        if (dayStartOf(entry.at).getTime() === dayStart.getTime()) {
          total.day -= entry.amount;
        }
      }
    }
  }

  return (policy) =>
    keysOf(policy).reduce<Usage>(
      (sum, key) => {
        const total = totals.get(scopeKey(key));
        return total
          ? {
              day: sum.day + total.day,
              month: sum.month + total.month,
              reserved: sum.reserved + total.reserved,
            }
          : sum;
      },
      { ...empty },
    );
};

export const findStale = (
  db: Pick<Db, "spendAuthorization">,
  orgId: string,
  network: PaymentNetwork,
  assetAddress: string | null,
  now: Date,
  limit: number,
) =>
  db.spendAuthorization.findMany({
    where: {
      organizationId: orgId,
      network,
      assetAddress,
      status: { in: LIVE_STATUSES },
      expiresAt: { lte: now },
    },
    orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
    take: limit,
    select: { id: true, status: true },
  });

export const trackChange = async (
  db: CounterDb,
  id: string,
  change: () => Promise<{ count: number }>,
): Promise<{ count: number }> => {
  const before = await db.spendAuthorization.findUnique({
    where: { id },
    select: COUNTED_SELECT,
  });
  const result = await change();
  if (result.count > 0) {
    const after = await db.spendAuthorization.findUnique({
      where: { id },
      select: COUNTED_SELECT,
    });
    await syncAuthorization(db, before, after);
  }
  return result;
};
