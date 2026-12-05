import { type CustomerQuotaPeriod, Prisma, prisma } from "@4mica/db";
import { walletAddressesFor } from "@controllers/payments/repository";
import type { OwnerScope } from "@controllers/shared";
import { amountText, optionalAmountText } from "@utils/amount";
import type {
  CreateCustomerCouponInput,
  CreateCustomerInput,
  CustomerActivityQuery,
  CustomerIdentityInput,
  GrantCustomerCreditInput,
  ListCustomersQuery,
  SetCustomerPolicyInput,
  SetCustomerStatusInput,
  UpdateCustomerCouponInput,
  UpdateCustomerIdentityInput,
} from "./schema";

export const CUSTOMER_IDENTITY_SELECT = {
  id: true,
  type: true,
  network: true,
  address: true,
  value: true,
  source: true,
  verifiedAt: true,
  validFrom: true,
  validUntil: true,
  blockedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.CustomerPaymentIdentitySelect;

export const CUSTOMER_SELECT = {
  id: true,
  name: true,
  email: true,
  type: true,
  status: true,
  statusReason: true,
  suspendedUntil: true,
  freeQuotaUnit: true,
  freeQuota: true,
  freeQuotaPeriod: true,
  quotaResetAt: true,
  discountPercent: true,
  discountFixed: true,
  minPaymentAmount: true,
  approvalThreshold: true,
  description: true,
  notes: true,
  dailyLimit: true,
  monthlyLimit: true,
  limitCurrency: true,
  createdAt: true,
  updatedAt: true,
  identities: {
    select: CUSTOMER_IDENTITY_SELECT,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.CustomerSelect;

type RawCustomer = Prisma.CustomerGetPayload<{
  select: typeof CUSTOMER_SELECT;
}>;
type RawIdentity = RawCustomer["identities"][number];

export interface SpendBucket {
  network: string;
  assetAddress: string | null;
  amount: string;
}

export interface CustomerSpend {
  totalSpend: SpendBucket[];
  recentSpend: SpendBucket[];
  txnCount: number;
  settledCount: number;
  failedCount: number;
  lastActiveAt: string | null;
}

export type CustomerIdentityRow = Omit<
  RawIdentity,
  "verifiedAt" | "validFrom" | "validUntil" | "blockedAt"
> & {
  verifiedAt: string | null;
  validFrom: string | null;
  validUntil: string | null;
  blockedAt: string | null;
};

type MoneyField =
  | "dailyLimit"
  | "monthlyLimit"
  | "freeQuota"
  | "discountPercent"
  | "discountFixed"
  | "minPaymentAmount"
  | "approvalThreshold";

export type CustomerRow = Omit<
  RawCustomer,
  MoneyField | "identities" | "suspendedUntil" | "quotaResetAt"
> & {
  [K in MoneyField]: string | null;
} & {
  suspendedUntil: string | null;
  quotaResetAt: string | null;
  identities: CustomerIdentityRow[];
  quotaUsed: string | null;
  quotaRemaining: string | null;
} & CustomerSpend;

const emptySpend = (): CustomerSpend => ({
  totalSpend: [],
  recentSpend: [],
  txnCount: 0,
  settledCount: 0,
  failedCount: 0,
  lastActiveAt: null,
});

const toIdentityRow = (row: RawIdentity): CustomerIdentityRow => ({
  ...row,
  verifiedAt: row.verifiedAt?.toISOString() ?? null,
  validFrom: row.validFrom?.toISOString() ?? null,
  validUntil: row.validUntil?.toISOString() ?? null,
  blockedAt: row.blockedAt?.toISOString() ?? null,
});

const toRow = (
  row: RawCustomer,
  spend: CustomerSpend,
  quota: QuotaUsage = { used: null, remaining: null },
): CustomerRow => {
  const {
    dailyLimit,
    monthlyLimit,
    freeQuota,
    discountPercent,
    discountFixed,
    minPaymentAmount,
    approvalThreshold,
    identities,
    suspendedUntil,
    quotaResetAt,
    ...rest
  } = row;

  return {
    ...rest,
    dailyLimit: optionalAmountText(dailyLimit),
    monthlyLimit: optionalAmountText(monthlyLimit),
    freeQuota: optionalAmountText(freeQuota),
    discountPercent: optionalAmountText(discountPercent),
    discountFixed: optionalAmountText(discountFixed),
    minPaymentAmount: optionalAmountText(minPaymentAmount),
    approvalThreshold: optionalAmountText(approvalThreshold),
    suspendedUntil: suspendedUntil?.toISOString() ?? null,
    quotaResetAt: quotaResetAt?.toISOString() ?? null,
    identities: identities.map(toIdentityRow),
    quotaUsed: quota.used,
    quotaRemaining: quota.remaining,
    ...spend,
  };
};

const escapeLike = (value: string): string =>
  value.replace(/[\\%_]/g, (match) => `\\${match}`);

const RECENT_WINDOW_DAYS = 30;

const recentSince = (): Date =>
  new Date(Date.now() - RECENT_WINDOW_DAYS * 24 * 60 * 60 * 1000);

const matchedPayments = (
  scope: OwnerScope,
  owned: Prisma.Sql,
  customerIds: Prisma.Sql,
): Prisma.Sql => Prisma.sql`
  SELECT i.customer_id,
         p.network::text AS network,
         p.asset_address,
         p.amount,
         p.status::text AS status,
         p.created_at
    FROM customer_payment_identities i
    JOIN payments p
      ON p.payer_address = i.address
     AND p.network       = i.network
     AND (i.valid_from  IS NULL OR p.created_at >= i.valid_from)
     AND (i.valid_until IS NULL OR p.created_at <  i.valid_until)
   WHERE i.owner_id = ${scope.ownerId} AND i.environment = CAST(${scope.environment} AS "Environment")
     AND i.type = 'WALLET'
     AND i.customer_id IN (${customerIds})
     AND p.recipient_address IN (${owned})
     AND p.owner_id = ${scope.ownerId} AND p.environment = CAST(${scope.environment} AS "Environment")
`;

interface ScalarRow {
  id: string;
  txn_count: bigint;
  settled_count: bigint;
  failed_count: bigint;
  last_active_at: Date | null;
}

interface SpendRow {
  customer_id: string;
  network: string;
  asset_address: string | null;
  total_amount: Prisma.Decimal | null;
  recent_amount: Prisma.Decimal | null;
}

const filterFor = (
  scope: OwnerScope,
  query: Pick<
    ListCustomersQuery,
    "q" | "type" | "status" | "network" | "source"
  >,
): Prisma.Sql => {
  const clauses: Prisma.Sql[] = [
    Prisma.sql`c.owner_id = ${scope.ownerId} AND c.environment = CAST(${scope.environment} AS "Environment")`,
    Prisma.sql`c.deleted_at IS NULL`,
  ];

  if (query.type) {
    clauses.push(Prisma.sql`c.type = ${query.type}::"CustomerType"`);
  }
  if (query.status) {
    clauses.push(Prisma.sql`c.status = ${query.status}::"CustomerStatus"`);
  }
  if (query.network) {
    clauses.push(Prisma.sql`EXISTS (
      SELECT 1 FROM customer_payment_identities i
       WHERE i.customer_id = c.id
         AND i.network = ${query.network}::"PaymentNetwork"
    )`);
  }
  if (query.source) {
    clauses.push(Prisma.sql`EXISTS (
      SELECT 1 FROM customer_payment_identities i
       WHERE i.customer_id = c.id
         AND i.source = ${query.source}::"CustomerIdentitySource"
    )`);
  }
  if (query.q) {
    const needle = `%${escapeLike(query.q)}%`;
    clauses.push(Prisma.sql`(
      c.name ILIKE ${needle}
      OR c.email ILIKE ${needle}
      OR c.description ILIKE ${needle}
      OR EXISTS (
        SELECT 1 FROM customer_payment_identities i
         WHERE i.customer_id = c.id
           AND (i.address ILIKE ${needle} OR i.value ILIKE ${needle})
      )
    )`);
  }

  return Prisma.join(clauses, " AND ");
};

const orderFor = (sort: ListCustomersQuery["sort"]): Prisma.Sql => {
  switch (sort) {
    case "totalSpend":
      return Prisma.sql`rank_total ASC, c.id ASC`;
    case "recentSpend":
      return Prisma.sql`rank_recent ASC, c.id ASC`;
    case "-recentSpend":
      return Prisma.sql`rank_recent DESC, c.id DESC`;
    case "txnCount":
      return Prisma.sql`txn_count ASC, c.id ASC`;
    case "-txnCount":
      return Prisma.sql`txn_count DESC, c.id DESC`;
    case "lastActiveAt":
      return Prisma.sql`last_active_at ASC NULLS FIRST, c.id ASC`;
    case "-lastActiveAt":
      return Prisma.sql`last_active_at DESC NULLS LAST, c.id DESC`;
    case "name":
      return Prisma.sql`c.name ASC, c.id ASC`;
    case "-name":
      return Prisma.sql`c.name DESC, c.id DESC`;
    case "createdAt":
      return Prisma.sql`c.created_at ASC, c.id ASC`;
    case "-createdAt":
      return Prisma.sql`c.created_at DESC, c.id DESC`;
    default:
      return Prisma.sql`rank_total DESC, c.id DESC`;
  }
};

const spendFor = async (
  scope: OwnerScope,
  customerIds: string[],
  addresses: string[],
): Promise<Map<string, CustomerSpend>> => {
  const byCustomer = new Map<string, CustomerSpend>(
    customerIds.map((id) => [id, emptySpend()]),
  );

  if (customerIds.length === 0 || addresses.length === 0) {
    return byCustomer;
  }

  const owned = Prisma.join(addresses);
  const ids = Prisma.join(customerIds);
  const since = recentSince();
  const matched = matchedPayments(scope, owned, ids);

  const [scalars, buckets] = await Promise.all([
    prisma.$queryRaw<ScalarRow[]>`
      WITH matched AS (${matched})
      SELECT m.customer_id AS id,
             COUNT(*) AS txn_count,
             COUNT(*) FILTER (WHERE m.status = 'SETTLED') AS settled_count,
             COUNT(*) FILTER (WHERE m.status = 'FAILED') AS failed_count,
             MAX(m.created_at) AS last_active_at
        FROM matched m
       GROUP BY 1
    `,
    prisma.$queryRaw<SpendRow[]>`
      WITH matched AS (${matched})
      SELECT m.customer_id,
             m.network,
             m.asset_address,
             SUM(m.amount) FILTER (WHERE m.status = 'SETTLED') AS total_amount,
             SUM(m.amount) FILTER (
               WHERE m.status = 'SETTLED' AND m.created_at >= ${since}
             ) AS recent_amount
        FROM matched m
       GROUP BY 1, 2, 3
       ORDER BY 2 ASC, 3 ASC
    `,
  ]);

  for (const row of scalars) {
    const entry = byCustomer.get(row.id);
    if (!entry) {
      continue;
    }
    entry.txnCount = Number(row.txn_count);
    entry.settledCount = Number(row.settled_count);
    entry.failedCount = Number(row.failed_count);
    entry.lastActiveAt = row.last_active_at?.toISOString() ?? null;
  }

  for (const row of buckets) {
    const entry = byCustomer.get(row.customer_id);
    if (!entry) {
      continue;
    }
    if (row.total_amount !== null) {
      entry.totalSpend.push({
        network: row.network,
        assetAddress: row.asset_address,
        amount: amountText(row.total_amount),
      });
    }
    if (row.recent_amount !== null) {
      entry.recentSpend.push({
        network: row.network,
        assetAddress: row.asset_address,
        amount: amountText(row.recent_amount),
      });
    }
  }

  return byCustomer;
};

export interface QuotaUsage {
  used: string | null;
  remaining: string | null;
}

export const quotaWindowStart = (
  period: CustomerQuotaPeriod,
  resetAt: Date | null,
  now = new Date(),
): Date | null => {
  if (period === "TOTAL") {
    return resetAt;
  }

  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );

  if (period === "WEEK") {
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  } else if (period === "MONTH") {
    start.setUTCDate(1);
  }

  return resetAt && resetAt > start ? resetAt : start;
};

const quotaUsageFor = async (
  scope: OwnerScope,
  customerId: string,
  customer: Pick<
    RawCustomer,
    "freeQuotaUnit" | "freeQuota" | "freeQuotaPeriod" | "quotaResetAt"
  >,
  addresses: string[],
): Promise<QuotaUsage> => {
  if (
    !customer.freeQuotaUnit ||
    !customer.freeQuota ||
    !customer.freeQuotaPeriod ||
    addresses.length === 0
  ) {
    return { used: null, remaining: null };
  }

  const since = quotaWindowStart(
    customer.freeQuotaPeriod,
    customer.quotaResetAt,
  );
  const owned = Prisma.join(addresses);
  const matched = matchedPayments(scope, owned, Prisma.join([customerId]));
  const window = since
    ? Prisma.sql`AND m.created_at >= ${since}`
    : Prisma.empty;

  const rows = await prisma.$queryRaw<{ used: Prisma.Decimal | null }[]>`
    WITH matched AS (${matched})
    SELECT ${
      customer.freeQuotaUnit === "REQUESTS"
        ? Prisma.sql`COUNT(*)::numeric`
        : Prisma.sql`COALESCE(SUM(m.amount) FILTER (WHERE m.status = 'SETTLED'), 0)`
    } AS used
      FROM matched m
     WHERE TRUE ${window}
  `;

  const used = rows[0]?.used ?? 0;
  const remaining = customer.freeQuota.minus(used);

  return {
    used: amountText(used),
    remaining: amountText(remaining.isNegative() ? 0 : remaining),
  };
};

export const listCustomers = async (
  scope: OwnerScope,
  query: ListCustomersQuery,
): Promise<{
  items: CustomerRow[];
  total: number;
  page: number;
  limit: number;
}> => {
  const addresses = await walletAddressesFor(scope);
  const filter = filterFor(scope, query);
  const skip = (query.page - 1) * query.limit;

  const owned =
    addresses.length > 0 ? Prisma.join(addresses) : Prisma.sql`NULL`;
  const since = recentSince();

  const [pageRows, totals] = await Promise.all([
    prisma.$queryRaw<{ id: string }[]>`
      WITH matched AS (
        SELECT i.customer_id,
               p.amount,
               p.status::text AS status,
               p.created_at
          FROM customer_payment_identities i
          JOIN payments p
            ON p.payer_address = i.address
           AND p.network       = i.network
           AND (i.valid_from  IS NULL OR p.created_at >= i.valid_from)
           AND (i.valid_until IS NULL OR p.created_at <  i.valid_until)
         WHERE i.owner_id = ${scope.ownerId} AND i.environment = CAST(${scope.environment} AS "Environment")
           AND i.type = 'WALLET'
           AND p.recipient_address IN (${owned})
           AND p.owner_id = ${scope.ownerId} AND p.environment = CAST(${scope.environment} AS "Environment")
      )
      SELECT c.id,
             COUNT(m.customer_id) AS txn_count,
             MAX(m.created_at) AS last_active_at,
             COALESCE(SUM(m.amount) FILTER (WHERE m.status = 'SETTLED'), 0)
               AS rank_total,
             COALESCE(SUM(m.amount) FILTER (
               WHERE m.status = 'SETTLED' AND m.created_at >= ${since}
             ), 0) AS rank_recent
        FROM customers c
        LEFT JOIN matched m ON m.customer_id = c.id
       WHERE ${filter}
       GROUP BY c.id
       ORDER BY ${orderFor(query.sort)}
       LIMIT ${query.limit} OFFSET ${skip}
    `,
    prisma.$queryRaw<{ total: bigint }[]>`
      SELECT COUNT(*) AS total FROM customers c WHERE ${filter}
    `,
  ]);

  const total = Number(totals[0]?.total ?? 0);
  const pageIds = pageRows.map((row) => row.id);

  if (pageIds.length === 0) {
    return { items: [], total, page: query.page, limit: query.limit };
  }

  const [rows, spend] = await Promise.all([
    prisma.customer.findMany({
      where: { id: { in: pageIds }, ...scope },
      select: CUSTOMER_SELECT,
    }),
    spendFor(scope, pageIds, addresses),
  ]);

  const byId = new Map(rows.map((row) => [row.id, row]));
  const items = pageIds
    .map((id) => byId.get(id))
    .filter((row): row is RawCustomer => row !== undefined)
    .map((row) => toRow(row, spend.get(row.id) ?? emptySpend()));

  return { items, total, page: query.page, limit: query.limit };
};

export const getCustomer = async (
  scope: OwnerScope,
  id: string,
): Promise<CustomerRow | null> => {
  const row = await prisma.customer.findFirst({
    where: { id, ...scope, deletedAt: null },
    select: CUSTOMER_SELECT,
  });

  if (!row) {
    return null;
  }

  const addresses = await walletAddressesFor(scope);
  const [spend, quota] = await Promise.all([
    spendFor(scope, [row.id], addresses),
    quotaUsageFor(scope, row.id, row, addresses),
  ]);

  return toRow(row, spend.get(row.id) ?? emptySpend(), quota);
};

export const ownsCustomer = async (
  scope: OwnerScope,
  id: string,
): Promise<boolean> => {
  const row = await prisma.customer.findFirst({
    where: { id, ...scope, deletedAt: null },
    select: { id: true },
  });

  return row !== null;
};

const toIdentityData = (input: CustomerIdentityInput) =>
  input.type === "WALLET"
    ? {
        type: input.type,
        network: input.network,
        address: input.address,
        value: null,
        source: input.source,
        validFrom: input.validFrom ? new Date(input.validFrom) : null,
        validUntil: input.validUntil ? new Date(input.validUntil) : null,
      }
    : {
        type: input.type,
        network: null,
        address: null,
        value: input.value,
        source: input.source,
        validFrom: input.validFrom ? new Date(input.validFrom) : null,
        validUntil: input.validUntil ? new Date(input.validUntil) : null,
      };

export const createCustomer = async (
  scope: OwnerScope,
  data: CreateCustomerInput,
): Promise<CustomerRow> => {
  const row = await prisma.customer.create({
    data: {
      ...scope,
      name: data.name,
      email: data.email ?? null,
      type: data.type,
      description: data.description ?? null,
      notes: data.notes ?? null,
      dailyLimit: data.dailyLimit ?? null,
      monthlyLimit: data.monthlyLimit ?? null,
      limitCurrency: data.limitCurrency,
      identities: {
        create: data.identities.map((identity) => ({
          ...scope,
          ...toIdentityData(identity),
        })),
      },
    },
    select: CUSTOMER_SELECT,
  });

  const addresses = await walletAddressesFor(scope);
  const spend = await spendFor(scope, [row.id], addresses);

  return toRow(row, spend.get(row.id) ?? emptySpend());
};

export const updateCustomer = async (
  scope: OwnerScope,
  id: string,
  data: Prisma.CustomerUpdateManyMutationInput,
): Promise<CustomerRow | null> => {
  const { count } = await prisma.customer.updateMany({
    where: { id, ...scope, deletedAt: null },
    data,
  });

  return count > 0 ? getCustomer(scope, id) : null;
};

export const addIdentity = async (
  scope: OwnerScope,
  customerId: string,
  input: CustomerIdentityInput,
): Promise<CustomerRow | null> => {
  await prisma.customerPaymentIdentity.create({
    data: { ...scope, customerId, ...toIdentityData(input) },
  });

  return getCustomer(scope, customerId);
};

export const setCustomerStatus = async (
  scope: OwnerScope,
  id: string,
  input: SetCustomerStatusInput,
): Promise<CustomerRow | null> => {
  const data: Prisma.CustomerUpdateManyMutationInput =
    input.status === "ACTIVE"
      ? { status: "ACTIVE", suspendedUntil: null, statusReason: null }
      : input.status === "SUSPENDED"
        ? {
            status: "SUSPENDED",
            suspendedUntil: new Date(input.suspendedUntil),
            statusReason: input.reason ?? null,
          }
        : {
            status: "BLOCKED",
            suspendedUntil: null,
            statusReason: input.reason ?? null,
          };

  const { count } = await prisma.customer.updateMany({
    where: { id, ...scope, deletedAt: null },
    data,
  });

  return count > 0 ? getCustomer(scope, id) : null;
};

export const setCustomerPolicy = async (
  scope: OwnerScope,
  id: string,
  input: SetCustomerPolicyInput,
): Promise<CustomerRow | null> => {
  const data: Prisma.CustomerUpdateManyMutationInput = { ...input };

  if (input.freeQuotaUnit !== undefined) {
    data.quotaResetAt = input.freeQuotaUnit === null ? null : new Date();
  }

  const { count } = await prisma.customer.updateMany({
    where: { id, ...scope, deletedAt: null },
    data,
  });

  return count > 0 ? getCustomer(scope, id) : null;
};

export const resetCustomerUsage = async (
  scope: OwnerScope,
  id: string,
): Promise<CustomerRow | null> => {
  const { count } = await prisma.customer.updateMany({
    where: { id, ...scope, deletedAt: null },
    data: { quotaResetAt: new Date() },
  });

  return count > 0 ? getCustomer(scope, id) : null;
};

export interface CreditBalance {
  total: string;
  promotional: string;
  prepaid: string;
}

export interface CustomerCreditRow {
  id: string;
  kind: string;
  amount: string;
  reason: string | null;
  createdAt: string;
}

const ZERO = "0";

const creditOf = (scope: OwnerScope, customerId: string) => ({
  ownerId: scope.ownerId,
  customerId,
  customer: { environment: scope.environment },
});

export const creditBalance = async (
  scope: OwnerScope,
  customerId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<CreditBalance> => {
  const rows = await db.customerCreditEntry.groupBy({
    by: ["kind"],
    where: creditOf(scope, customerId),
    _sum: { amount: true },
  });

  const byKind = new Map(
    rows.map((row) => [row.kind, row._sum?.amount ?? new Prisma.Decimal(0)]),
  );

  const total = rows.reduce(
    (sum, row) => sum.plus(row._sum?.amount ?? 0),
    new Prisma.Decimal(0),
  );

  return {
    total: amountText(total),
    promotional: amountText(byKind.get("PROMOTIONAL") ?? ZERO),
    prepaid: amountText(byKind.get("PREPAID") ?? ZERO),
  };
};

export const listCreditEntries = async (
  scope: OwnerScope,
  customerId: string,
  limit = 50,
): Promise<CustomerCreditRow[]> => {
  const rows = await prisma.customerCreditEntry.findMany({
    where: creditOf(scope, customerId),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
    select: {
      id: true,
      kind: true,
      amount: true,
      reason: true,
      createdAt: true,
    },
  });

  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    amount: amountText(row.amount),
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
  }));
};

export const grantCredit = async (
  scope: OwnerScope,
  customerId: string,
  input: GrantCustomerCreditInput,
): Promise<CustomerCreditRow | null> => {
  const row = await prisma.$transaction(
    async (tx) => {
      const customer = await tx.customer.findFirst({
        where: { id: customerId, ...scope },
        select: { id: true },
      });
      if (!customer) {
        return null;
      }
      if (input.amount.startsWith("-")) {
        const { _sum } = await tx.customerCreditEntry.aggregate({
          where: creditOf(scope, customerId),
          _sum: { amount: true },
        });
        const after = (_sum.amount ?? new Prisma.Decimal(0)).plus(input.amount);

        if (after.isNegative()) {
          return null;
        }
      }

      return tx.customerCreditEntry.create({
        data: {
          ownerId: scope.ownerId,
          customerId,
          kind: input.kind,
          amount: input.amount,
          reason: input.reason ?? null,
        },
        select: {
          id: true,
          kind: true,
          amount: true,
          reason: true,
          createdAt: true,
        },
      });
    },
    { isolationLevel: "Serializable" },
  );

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    kind: row.kind,
    amount: amountText(row.amount),
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
  };
};

export const zeroCredit = async (
  scope: OwnerScope,
  customerId: string,
  reason: string | null,
): Promise<CreditBalance> => {
  await prisma.$transaction(
    async (tx) => {
      const balance = await creditBalance(scope, customerId, tx);

      if (Number(balance.total) !== 0) {
        await tx.customerCreditEntry.create({
          data: {
            ownerId: scope.ownerId,
            customerId,
            kind: "ADJUSTMENT",
            amount: new Prisma.Decimal(balance.total).negated(),
            reason,
          },
        });
      }
    },
    { isolationLevel: "Serializable" },
  );

  return creditBalance(scope, customerId);
};

export const CUSTOMER_COUPON_SELECT = {
  id: true,
  code: true,
  kind: true,
  value: true,
  expiresAt: true,
  usageLimit: true,
  timesRedeemed: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.CustomerCouponSelect;

type RawCoupon = Prisma.CustomerCouponGetPayload<{
  select: typeof CUSTOMER_COUPON_SELECT;
}>;

export type CustomerCouponRow = Omit<
  RawCoupon,
  "value" | "expiresAt" | "revokedAt" | "createdAt" | "updatedAt"
> & {
  value: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
  unusableReason: "revoked" | "expired" | "exhausted" | null;
};

const couponUnusableReason = (
  row: RawCoupon,
  now = new Date(),
): CustomerCouponRow["unusableReason"] => {
  if (row.revokedAt) {
    return "revoked";
  }
  if (row.expiresAt && row.expiresAt <= now) {
    return "expired";
  }
  if (row.usageLimit !== null && row.timesRedeemed >= row.usageLimit) {
    return "exhausted";
  }
  return null;
};

const toCouponRow = (row: RawCoupon): CustomerCouponRow => ({
  ...row,
  value: amountText(row.value),
  expiresAt: row.expiresAt?.toISOString() ?? null,
  revokedAt: row.revokedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  unusableReason: couponUnusableReason(row),
});

export const listCoupons = async (
  scope: OwnerScope,
  customerId: string,
): Promise<CustomerCouponRow[]> => {
  const rows = await prisma.customerCoupon.findMany({
    where: { ...scope, customerId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: CUSTOMER_COUPON_SELECT,
  });

  return rows.map(toCouponRow);
};

export const createCoupon = async (
  scope: OwnerScope,
  customerId: string,
  input: CreateCustomerCouponInput,
): Promise<CustomerCouponRow> => {
  const row = await prisma.customerCoupon.create({
    data: {
      ...scope,
      customerId,
      code: input.code,
      kind: input.kind,
      value: input.value,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      usageLimit: input.usageLimit ?? null,
    },
    select: CUSTOMER_COUPON_SELECT,
  });

  return toCouponRow(row);
};

export const updateCoupon = async (
  scope: OwnerScope,
  customerId: string,
  couponId: string,
  input: UpdateCustomerCouponInput,
): Promise<CustomerCouponRow | null> => {
  const data: Prisma.CustomerCouponUpdateManyMutationInput = {};

  if (input.expiresAt !== undefined) {
    data.expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
  }
  if (input.usageLimit !== undefined) {
    data.usageLimit = input.usageLimit;
  }
  if (input.revoked !== undefined) {
    data.revokedAt = input.revoked ? new Date() : null;
  }

  const { count } = await prisma.customerCoupon.updateMany({
    where: { id: couponId, customerId, ...scope },
    data,
  });

  if (count === 0) {
    return null;
  }

  const row = await prisma.customerCoupon.findFirst({
    where: { id: couponId, customerId, ...scope },
    select: CUSTOMER_COUPON_SELECT,
  });

  return row ? toCouponRow(row) : null;
};

export const deleteCoupon = async (
  scope: OwnerScope,
  customerId: string,
  couponId: string,
): Promise<boolean> => {
  const { count } = await prisma.customerCoupon.deleteMany({
    where: { id: couponId, customerId, ...scope },
  });

  return count > 0;
};

export interface ResolvedPayer {
  customer: RawCustomer & { id: string };
  identityBlocked: boolean;
}

export const resolveCustomerForPayer = async (
  scope: OwnerScope,
  network: string,
  address: string,
  at = new Date(),
  db: Prisma.TransactionClient = prisma,
): Promise<ResolvedPayer | null> => {
  const identity = await db.customerPaymentIdentity.findFirst({
    where: {
      ...scope,
      type: "WALLET",
      address,
      network: network as never,
      customer: { deletedAt: null },
      AND: [
        { OR: [{ validFrom: null }, { validFrom: { lte: at } }] },
        { OR: [{ validUntil: null }, { validUntil: { gt: at } }] },
      ],
    },
    select: {
      blockedAt: true,
      customer: { select: CUSTOMER_SELECT },
    },
  });

  if (!identity?.customer) {
    return null;
  }

  return {
    customer: identity.customer,
    identityBlocked: identity.blockedAt !== null,
  };
};

export interface Redemption {
  paymentId: string;
  customerId: string | null;
  couponCode: string | null;
  couponRedeemed: boolean;
  creditRequested: string | null;
  creditDrawn: string;
}

export const redeemPaymentBenefits = async (
  scope: OwnerScope,
  paymentId: string,
  now = new Date(),
): Promise<Redemption | null> =>
  prisma.$transaction(
    async (tx) => {
      const { count } = await tx.payment.updateMany({
        where: {
          id: paymentId,
          ...scope,
          status: "SETTLED",
          redeemedAt: null,
          OR: [{ couponCode: { not: null } }, { creditApplied: { not: null } }],
        },
        data: { redeemedAt: now },
      });

      if (count === 0) {
        return null;
      }

      const payment = await tx.payment.findUniqueOrThrow({
        where: { id: paymentId },
        select: {
          reqId: true,
          payerAddress: true,
          network: true,
          couponCode: true,
          creditApplied: true,
          createdAt: true,
        },
      });

      const redemption: Redemption = {
        paymentId,
        customerId: null,
        couponCode: payment.couponCode,
        couponRedeemed: false,
        creditRequested: optionalAmountText(payment.creditApplied),
        creditDrawn: "0",
      };

      const resolved = await resolveCustomerForPayer(
        scope,
        payment.network,
        payment.payerAddress,
        payment.createdAt,
        tx,
      );

      if (!resolved) {
        return redemption;
      }

      const customerId = resolved.customer.id;
      redemption.customerId = customerId;

      if (payment.couponCode) {
        const redeemed = await tx.customerCoupon.updateMany({
          where: {
            ...scope,
            customerId,
            code: payment.couponCode,
            revokedAt: null,
            AND: [
              { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
              {
                OR: [
                  { usageLimit: null },
                  {
                    timesRedeemed: {
                      lt: prisma.customerCoupon.fields.usageLimit,
                    },
                  },
                ],
              },
            ],
          },
          data: { timesRedeemed: { increment: 1 } },
        });
        redemption.couponRedeemed = redeemed.count > 0;
      }

      if (payment.creditApplied?.greaterThan(0)) {
        const { _sum } = await tx.customerCreditEntry.aggregate({
          where: { ownerId: scope.ownerId, customerId },
          _sum: { amount: true },
        });
        const balance = _sum.amount ?? new Prisma.Decimal(0);
        const drawn = Prisma.Decimal.min(payment.creditApplied, balance);

        if (drawn.greaterThan(0)) {
          await tx.customerCreditEntry.create({
            data: {
              ownerId: scope.ownerId,
              customerId,
              kind: "ADJUSTMENT",
              amount: drawn.negated(),
              reason: `payment ${payment.reqId}`,
            },
          });
          redemption.creditDrawn = amountText(drawn);
        }
      }

      return redemption;
    },
    { isolationLevel: "Serializable" },
  );

export const findCouponByCode = async (
  scope: OwnerScope,
  customerId: string,
  code: string,
): Promise<CustomerCouponRow | null> => {
  const row = await prisma.customerCoupon.findFirst({
    where: { ...scope, customerId, code },
    select: CUSTOMER_COUPON_SELECT,
  });

  return row ? toCouponRow(row) : null;
};

export interface SpendLimitUsage {
  dailySpent: string | null;
  monthlySpent: string | null;
}

export const spendLimitUsageFor = async (
  scope: OwnerScope,
  customer: Pick<RawCustomer, "dailyLimit" | "monthlyLimit"> & { id: string },
  now = new Date(),
): Promise<SpendLimitUsage> => {
  if (!customer.dailyLimit && !customer.monthlyLimit) {
    return { dailySpent: null, monthlySpent: null };
  }

  const addresses = await walletAddressesFor(scope);

  if (addresses.length === 0) {
    return { dailySpent: "0", monthlySpent: "0" };
  }

  const dayStart = quotaWindowStart("DAY", null, now) as Date;
  const monthStart = quotaWindowStart("MONTH", null, now) as Date;
  const matched = matchedPayments(
    scope,
    Prisma.join(addresses),
    Prisma.join([customer.id]),
  );

  const rows = await prisma.$queryRaw<
    {
      daily_spent: Prisma.Decimal | null;
      monthly_spent: Prisma.Decimal | null;
    }[]
  >`
    WITH matched AS (${matched})
    SELECT COALESCE(SUM(m.amount) FILTER (WHERE m.created_at >= ${dayStart}), 0) AS daily_spent,
           COALESCE(SUM(m.amount) FILTER (WHERE m.created_at >= ${monthStart}), 0) AS monthly_spent
      FROM matched m
     WHERE m.status <> 'FAILED'
  `;

  return {
    dailySpent: amountText(rows[0]?.daily_spent ?? 0),
    monthlySpent: amountText(rows[0]?.monthly_spent ?? 0),
  };
};

export const quotaRemainingFor = async (
  scope: OwnerScope,
  customer: RawCustomer & { id: string },
): Promise<string | null> => {
  const addresses = await walletAddressesFor(scope);
  const usage = await quotaUsageFor(scope, customer.id, customer, addresses);

  return usage.remaining;
};

export const updateIdentity = async (
  scope: OwnerScope,
  customerId: string,
  identityId: string,
  input: UpdateCustomerIdentityInput,
): Promise<CustomerRow | null> => {
  const data: Prisma.CustomerPaymentIdentityUpdateManyMutationInput = {};

  if (input.source !== undefined) {
    data.source = input.source;
  }
  if (input.validFrom !== undefined) {
    data.validFrom = input.validFrom ? new Date(input.validFrom) : null;
  }
  if (input.validUntil !== undefined) {
    data.validUntil = input.validUntil ? new Date(input.validUntil) : null;
  }
  if (input.blocked !== undefined) {
    data.blockedAt = input.blocked ? new Date() : null;
  }

  const { count } = await prisma.customerPaymentIdentity.updateMany({
    where: { id: identityId, customerId, ...scope },
    data,
  });

  return count > 0 ? getCustomer(scope, customerId) : null;
};

export const removeIdentity = async (
  scope: OwnerScope,
  customerId: string,
  identityId: string,
): Promise<boolean> => {
  const { count } = await prisma.customerPaymentIdentity.deleteMany({
    where: { id: identityId, customerId, ...scope },
  });

  return count > 0;
};

export const softDeleteCustomer = async (
  scope: OwnerScope,
  id: string,
): Promise<boolean> => {
  const row = await prisma.customer.findFirst({
    where: { id, ...scope, deletedAt: null },
    select: { id: true },
  });

  if (!row) {
    return false;
  }

  await prisma.$transaction([
    prisma.customerPaymentIdentity.deleteMany({
      where: { customerId: row.id },
    }),
    prisma.customer.update({
      where: { id: row.id },
      data: { deletedAt: new Date() },
    }),
  ]);

  return true;
};

export const batchSoftDeleteCustomers = async (
  scope: OwnerScope,
  ids: string[],
): Promise<{ deleted: string[]; notFound: string[] }> => {
  const owned = await prisma.customer.findMany({
    where: { id: { in: ids }, ...scope, deletedAt: null },
    select: { id: true },
  });

  const deleted = owned.map((row) => row.id);

  if (deleted.length > 0) {
    await prisma.$transaction([
      prisma.customerPaymentIdentity.deleteMany({
        where: { customerId: { in: deleted } },
      }),
      prisma.customer.updateMany({
        where: { id: { in: deleted } },
        data: { deletedAt: new Date() },
      }),
    ]);
  }

  const deletedSet = new Set(deleted);

  return { deleted, notFound: ids.filter((id) => !deletedSet.has(id)) };
};

export const customerOverview = async (
  scope: OwnerScope,
  customerId: string,
): Promise<CustomerSpend & { firstSeenAt: string | null }> => {
  const addresses = await walletAddressesFor(scope);
  const spend = await spendFor(scope, [customerId], addresses);
  const base = spend.get(customerId) ?? emptySpend();

  if (addresses.length === 0 || base.txnCount === 0) {
    return { ...base, firstSeenAt: null };
  }

  const rows = await prisma.$queryRaw<{ first_seen_at: Date | null }[]>`
    WITH matched AS (${matchedPayments(
      scope,
      Prisma.join(addresses),
      Prisma.join([customerId]),
    )})
    SELECT MIN(m.created_at) AS first_seen_at FROM matched m
  `;

  return {
    ...base,
    firstSeenAt: rows[0]?.first_seen_at?.toISOString() ?? null,
  };
};

export interface BreakdownEntry {
  kind: "listing" | "agent" | "unattributed";
  id: string | null;
  slug: string | null;
  name: string | null;
  txnCount: number;
  volume: SpendBucket[];
}

interface BreakdownRow {
  listing_id: string | null;
  agent_id: string | null;
  listing_slug: string | null;
  listing_name: string | null;
  agent_slug: string | null;
  agent_name: string | null;
  network: string;
  asset_address: string | null;
  txn_count: bigint;
  amount: Prisma.Decimal | null;
}

export const customerBreakdown = async (
  scope: OwnerScope,
  customerId: string,
): Promise<BreakdownEntry[]> => {
  const addresses = await walletAddressesFor(scope);

  if (addresses.length === 0) {
    return [];
  }

  const owned = Prisma.join(addresses);

  const rows = await prisma.$queryRaw<BreakdownRow[]>`
    SELECT p.listing_id,
           p.agent_id,
           l.slug AS listing_slug,
           l.name AS listing_name,
           a.slug AS agent_slug,
           a.name AS agent_name,
           p.network::text AS network,
           p.asset_address,
           COUNT(*) AS txn_count,
           SUM(p.amount) FILTER (WHERE p.status = 'SETTLED') AS amount
      FROM customer_payment_identities i
      JOIN payments p
        ON p.payer_address = i.address
       AND p.network       = i.network
       AND (i.valid_from  IS NULL OR p.created_at >= i.valid_from)
       AND (i.valid_until IS NULL OR p.created_at <  i.valid_until)
      LEFT JOIN api_listings l ON l.id = p.listing_id
      LEFT JOIN agents a ON a.id = p.agent_id
     WHERE i.owner_id = ${scope.ownerId} AND i.environment = CAST(${scope.environment} AS "Environment")
       AND i.type = 'WALLET'
       AND i.customer_id = ${customerId}
       AND p.recipient_address IN (${owned})
       AND p.owner_id = ${scope.ownerId} AND p.environment = CAST(${scope.environment} AS "Environment")
     GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
     ORDER BY 7 ASC, 8 ASC
  `;

  const byTarget = new Map<string, BreakdownEntry>();

  for (const row of rows) {
    const kind: BreakdownEntry["kind"] = row.listing_id
      ? "listing"
      : row.agent_id
        ? "agent"
        : "unattributed";
    const id = row.listing_id ?? row.agent_id ?? null;
    const key = `${kind}:${id ?? "none"}`;

    const entry =
      byTarget.get(key) ??
      ({
        kind,
        id,
        slug: row.listing_slug ?? row.agent_slug ?? null,
        name: row.listing_name ?? row.agent_name ?? null,
        txnCount: 0,
        volume: [],
      } satisfies BreakdownEntry);

    entry.txnCount += Number(row.txn_count);

    if (row.amount !== null) {
      entry.volume.push({
        network: row.network,
        assetAddress: row.asset_address,
        amount: amountText(row.amount),
      });
    }

    byTarget.set(key, entry);
  }

  return [...byTarget.values()];
};

const activityOrder = (sort: CustomerActivityQuery["sort"]): Prisma.Sql => {
  switch (sort) {
    case "createdAt":
      return Prisma.sql`p.created_at ASC, p.id ASC`;
    case "amount":
      return Prisma.sql`p.amount ASC, p.id ASC`;
    case "-amount":
      return Prisma.sql`p.amount DESC, p.id DESC`;
    default:
      return Prisma.sql`p.created_at DESC, p.id DESC`;
  }
};

export interface CustomerPaymentRow {
  id: string;
  listingId: string | null;
  agentId: string | null;
  payerAddress: string;
  recipientAddress: string;
  network: string;
  assetAddress: string | null;
  amount: string;
  status: string;
  failureReason: string | null;
  reqId: string;
  txHash: string | null;
  resource: string | null;
  description: string | null;
  settledAt: string | null;
  createdAt: string;
  updatedAt: string;
  listingSlug: string | null;
  listingName: string | null;
  agentSlug: string | null;
  agentName: string | null;
  direction: "received";
}

interface RawActivityRow {
  id: string;
  listing_id: string | null;
  agent_id: string | null;
  payer_address: string;
  recipient_address: string;
  network: string;
  asset_address: string | null;
  amount: Prisma.Decimal;
  status: string;
  failure_reason: string | null;
  req_id: string;
  tx_hash: string | null;
  resource: string | null;
  description: string | null;
  settled_at: Date | null;
  created_at: Date;
  updated_at: Date;
  listing_slug: string | null;
  listing_name: string | null;
  agent_slug: string | null;
  agent_name: string | null;
}

export const customerActivity = async (
  scope: OwnerScope,
  customerId: string,
  query: CustomerActivityQuery,
): Promise<{
  items: CustomerPaymentRow[];
  total: number;
  page: number;
  limit: number;
}> => {
  const addresses = await walletAddressesFor(scope);

  if (addresses.length === 0) {
    return { items: [], total: 0, page: query.page, limit: query.limit };
  }

  const owned = Prisma.join(addresses);
  const skip = (query.page - 1) * query.limit;

  const clauses: Prisma.Sql[] = [
    Prisma.sql`i.owner_id = ${scope.ownerId} AND i.environment = CAST(${scope.environment} AS "Environment")`,
    Prisma.sql`i.type = 'WALLET'`,
    Prisma.sql`i.customer_id = ${customerId}`,
    Prisma.sql`p.recipient_address IN (${owned})`,
    Prisma.sql`p.owner_id = ${scope.ownerId} AND p.environment = CAST(${scope.environment} AS "Environment")`,
  ];

  if (query.status) {
    clauses.push(Prisma.sql`p.status = ${query.status}::"PaymentStatus"`);
  }
  if (query.network) {
    clauses.push(Prisma.sql`p.network = ${query.network}::"PaymentNetwork"`);
  }

  const where = Prisma.join(clauses, " AND ");

  const from = Prisma.sql`
    FROM customer_payment_identities i
    JOIN payments p
      ON p.payer_address = i.address
     AND p.network       = i.network
     AND (i.valid_from  IS NULL OR p.created_at >= i.valid_from)
     AND (i.valid_until IS NULL OR p.created_at <  i.valid_until)
    LEFT JOIN api_listings l ON l.id = p.listing_id
    LEFT JOIN agents a ON a.id = p.agent_id
  `;

  const [rows, totals] = await Promise.all([
    prisma.$queryRaw<RawActivityRow[]>`
      SELECT p.id,
             p.listing_id,
             p.agent_id,
             p.payer_address,
             p.recipient_address,
             p.network::text AS network,
             p.asset_address,
             p.amount,
             p.status::text AS status,
             p.failure_reason,
             p.req_id,
             p.tx_hash,
             p.resource,
             p.description,
             p.settled_at,
             p.created_at,
             p.updated_at,
             l.slug AS listing_slug,
             l.name AS listing_name,
             a.slug AS agent_slug,
             a.name AS agent_name
      ${from}
       WHERE ${where}
       ORDER BY ${activityOrder(query.sort)}
       LIMIT ${query.limit} OFFSET ${skip}
    `,
    prisma.$queryRaw<{ total: bigint }[]>`
      SELECT COUNT(*) AS total ${from} WHERE ${where}
    `,
  ]);

  return {
    items: rows.map((row) => ({
      id: row.id,
      listingId: row.listing_id,
      agentId: row.agent_id,
      payerAddress: row.payer_address,
      recipientAddress: row.recipient_address,
      network: row.network,
      assetAddress: row.asset_address,
      amount: amountText(row.amount),
      status: row.status,
      failureReason: row.failure_reason,
      reqId: row.req_id,
      txHash: row.tx_hash,
      resource: row.resource,
      description: row.description,
      settledAt: row.settled_at?.toISOString() ?? null,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      listingSlug: row.listing_slug,
      listingName: row.listing_name,
      agentSlug: row.agent_slug,
      agentName: row.agent_name,
      direction: "received" as const,
    })),
    total: Number(totals[0]?.total ?? 0),
    page: query.page,
    limit: query.limit,
  };
};
