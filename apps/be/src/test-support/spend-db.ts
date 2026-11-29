import { vi } from "vitest";
import { memoryTable } from "./memory-table";
import { tenancyMocks, visibilityRows } from "./tenancy";

type Row = Record<string, unknown>;

export const createSpendDb = () => {
  const approvalRequest = memoryTable<Row>(() => ({
    status: "PENDING",
    projectId: null,
    requestedById: null,
    requestedByApiKeyId: null,
    decidedAt: null,
    executedAt: null,
  }));

  const approvalDecision = memoryTable<Row>(() => ({
    vote: "APPROVE",
    comment: null,
  }));

  const spendAuthorization = memoryTable<Row>(
    () => ({
      apiKeyId: null,
      agentId: null,
      assetAddress: null,
      reqId: null,
      deniedReason: null,
      policyId: null,
      approvalRequestId: null,
      paymentId: null,
      matchedAt: null,
      authorizedAmount: null,
      settledAmount: null,
      reqIdConflict: null,
      consumedAt: null,
    }),
    {
      decorate: (row) => {
        const approval = approvalRequest.rows.find(
          (entry) => entry.id === row.approvalRequestId,
        );
        return {
          ...row,
          approvalRequest: approval
            ? { status: approval.status, expiresAt: approval.expiresAt }
            : null,
        };
      },
      order: (a, b) =>
        (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime(),
      derive: (row) => ({ committedAt: row.createdAt }),
    },
  );

  const spendingPolicy = memoryTable<Row>(
    () => ({
      projectId: null,
      agentId: null,
      apiKeyId: null,
      mode: "ENFORCE",
      network: null,
      assetAddress: null,
      perPaymentLimit: null,
      dailyLimit: null,
      monthlyLimit: null,
      approvalThreshold: null,
      approvalsRequired: 1,
      allowedRecipients: [],
      alertThresholds: [80, 100],
      frozenAt: null,
      enabled: true,
      createdById: null,
      deletedAt: null,
    }),
    { decorate: (row) => ({ ...row, createdBy: null }) },
  );

  const financialAlert = memoryTable<Row>(
    () => ({
      projectId: null,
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
  }));
  const governanceSettings = memoryTable<Row>(() => ({
    approvalsRequired: 0,
    governedActions: [],
    approvalTtlHours: 72,
    financeRecipientIds: [],
  }));

  const spendUsageCounter = memoryTable<Row>(() => ({
    amount: "0",
    reserved: "0",
  }));
  const spendUsagePayment = memoryTable<Row>(() => ({}));
  const findCounters = spendUsageCounter.findMany;
  let depth = 0;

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
  const project = tenancy.project;
  const $executeRaw = vi.fn(async () => 0);

  const $queryRaw = vi.fn(
    async (strings: TemplateStringsArray, ...values: unknown[]) =>
      (await visibilityRows(tenancy, strings, values)) ?? [],
  );

  const prisma: Record<string, unknown> = {
    approvalRequest,
    approvalDecision,
    spendAuthorization,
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
    project,
    apiKey,
    user,
    organization,
    business: { findUnique: vi.fn(), upsert: vi.fn() },
    $executeRaw,
    $queryRaw,
  };
  const rebuildUsage = async () => {
    const { HOLDING_STATUSES, recountPayment, syncAuthorization } =
      await import("@controllers/spend/usage");
    spendUsageCounter.rows.length = 0;
    spendUsagePayment.rows.length = 0;
    const db = prisma as never;
    for (const row of spendAuthorization.rows) {
      if (HOLDING_STATUSES.includes(row.status as never)) {
        await syncAuthorization(db, null, {
          ...row,
          agentId: row.agentId ?? null,
          apiKeyId: row.apiKeyId ?? null,
          issuedByKeyId: row.issuedByKeyId ?? null,
          assetAddress: row.assetAddress ?? null,
          reqId: row.reqId ?? null,
          authorizedAmount: row.authorizedAmount ?? null,
          paymentId: row.paymentId ?? null,
        } as never);
      }
    }
    for (const entry of payment.rows) {
      for (const owner of wallet.rows.filter(
        (candidate) =>
          candidate.address === entry.payerAddress &&
          candidate.network === entry.network,
      )) {
        await recountPayment(db, owner.organizationId as string, {
          network: entry.network as never,
          assetAddress: (entry.assetAddress ?? null) as string | null,
          payerAddress: entry.payerAddress as string,
          reqId: entry.reqId as string,
        });
      }
    }
  };
  spendUsageCounter.findMany = async (args) => {
    if (depth === 0) {
      depth++;
      try {
        await rebuildUsage();
      } finally {
        depth--;
      }
    }
    return findCounters(args);
  };
  prisma.$transaction = vi.fn(async (work: unknown) => {
    if (typeof work !== "function") {
      return Promise.all(work as Promise<unknown>[]);
    }
    if (depth === 0) {
      await rebuildUsage();
    }
    depth++;
    try {
      return await (work as (tx: unknown) => unknown)(prisma);
    } finally {
      depth--;
    }
  });

  const tables = [
    spendUsageCounter,
    spendUsagePayment,
    approvalRequest,
    approvalDecision,
    spendAuthorization,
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
    approvalRequest,
    approvalDecision,
    spendAuthorization,
    spendingPolicy,
    financialAlert,
    wallet,
    agent,
    payment,
    governanceSettings,
    membership,
    auditLog: tenancy.auditLog,
    project,
    apiKey,
    user,
    organization,
    $executeRaw,
    $queryRaw,
    tenancy: { membership, auditLog: tenancy.auditLog, project },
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
