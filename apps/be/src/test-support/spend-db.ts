import { vi } from "vitest";
import { memoryTable } from "./memory-table";
import { accessLockRows, tenancyMocks } from "./tenancy";

type Row = Record<string, unknown>;

export const createSpendDb = () => {
  const spendingPolicy = memoryTable<Row>(
    () => ({
      agentId: null,
      network: null,
      assetAddress: null,
      dailyLimit: null,
      monthlyLimit: null,
      alertThresholds: [80, 100],
      enabled: true,
      createdById: null,
      deletedAt: null,
    }),
    { decorate: (row) => ({ ...row, createdBy: null }) },
  );

  const financialAlert = memoryTable<Row>(
    () => ({
      policyId: null,
      dedupeKey: null,
      acknowledgedAt: null,
      acknowledgedById: null,
    }),
    { unique: [["organizationId", "dedupeKey"]] },
  );

  const wallet = memoryTable<Row>(() => ({
    status: "ACTIVE",
    role: "BOTH",
  }));
  const agent = memoryTable<Row>(() => ({
    deletedAt: null,
    payerWallet: null,
  }));
  const payment = memoryTable<Row>(() => ({
    assetAddress: null,
    status: "SETTLED",
    reconciliationState: "PENDING",
  }));
  const governanceSettings = memoryTable<Row>(() => ({
    financeRecipientIds: [],
    auditRetentionDays: null,
  }));

  const spendUsageCounter = memoryTable<Row>(() => ({ amount: "0" }));
  const spendUsagePayment = memoryTable<Row>(() => ({}));

  const tenancy = tenancyMocks();
  const membership = { ...tenancy.membership, findMany: vi.fn() };
  const apiKey = {
    findUnique: vi.fn(),
    update: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
  };
  const user = {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    update: vi.fn(),
    findMany: vi.fn(),
  };
  const organization = { findUnique: vi.fn() };
  const environment = tenancy.environment;
  const $executeRaw = vi.fn(async () => 0);

  const $queryRaw = vi.fn(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join("?").includes("FROM payments")) {
        const found = payment.rows.find((row) => row.id === values[0]);
        return found
          ? [{ state: found.reconciliationState, status: found.status }]
          : [];
      }
      return (await accessLockRows(tenancy, strings, values)) ?? [];
    },
  );

  const prisma: Record<string, unknown> = {
    spendingPolicy,
    spendUsageCounter,
    spendUsagePayment,
    financialAlert,
    wallet,
    agent,
    payment,
    governanceSettings,
    membership,
    auditLog: tenancy.auditLog,
    environment,
    apiKey,
    user,
    organization,
    business: { findUnique: vi.fn(), upsert: vi.fn() },
    $executeRaw,
    $queryRaw,
  };
  prisma.$transaction = vi.fn(async (work: unknown) =>
    typeof work === "function"
      ? (work as (tx: unknown) => unknown)(prisma)
      : Promise.all(work as Promise<unknown>[]),
  );

  const tables = [
    spendUsageCounter,
    spendUsagePayment,
    spendingPolicy,
    financialAlert,
    wallet,
    agent,
    payment,
    governanceSettings,
  ];

  return {
    prisma,
    spendUsageCounter,
    spendUsagePayment,
    spendingPolicy,
    financialAlert,
    wallet,
    agent,
    payment,
    governanceSettings,
    membership,
    auditLog: tenancy.auditLog,
    environment,
    apiKey,
    user,
    organization,
    $executeRaw,
    $queryRaw,
    tenancy: { membership, auditLog: tenancy.auditLog, environment },
    reset: () => {
      for (const table of tables) {
        table.rows.length = 0;
      }
      for (const group of [apiKey, user, organization]) {
        for (const fn of Object.values(group)) {
          fn.mockReset();
        }
      }
      membership.findMany.mockReset();
      $executeRaw.mockClear();
      $queryRaw.mockClear();
    },
  };
};

export type SpendDb = ReturnType<typeof createSpendDb>;
