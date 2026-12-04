import { toUnits } from "@utils/units";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SpendDb } from "@/test-support/spend-db";
import { ORG_ID, OTHER_ORG_ID } from "@/test-support/tenancy";

const h = vi.hoisted(() => ({ db: null as unknown as SpendDb }));

vi.mock("@4mica/db", async () => {
  const { createSpendDb } = await import("@/test-support/spend-db");
  h.db = createSpendDb();
  return { prisma: h.db.prisma, disconnect: vi.fn(async () => {}) };
});

const { countReportedPayment, REPORTED_PAYMENT_SELECT } = await import(
  "./count"
);
const { readUsage } = await import("./usage");

const NOW = new Date("2026-11-27T12:00:00.000Z");
const DAY = new Date("2026-11-27T00:00:00.000Z");
const MONTH = new Date("2026-11-01T00:00:00.000Z");
const USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const PAYER = "0x1111111111111111111111111111111111111111";
const STRANGER = "0x2222222222222222222222222222222222222222";
const RECIPIENT = "0x6c5cc69e4c4863dbc3439ab2673806ea7715ebd5";
const AGENT_ID = "019fce62-0000-7000-8000-0000000000c1";

const db = () => h.db;

const report = (over: Record<string, unknown> = {}) => {
  const [row] = db().payment.seed({
    organizationId: OTHER_ORG_ID,
    reqId: `0x${db().payment.rows.length + 1}`,
    network: "BASE_SEPOLIA",
    assetAddress: USDC,
    payerAddress: PAYER,
    recipientAddress: RECIPIENT,
    amount: "30",
    createdAt: NOW,
    ...over,
  }) as [Record<string, unknown>];
  return Object.fromEntries(
    Object.keys(REPORTED_PAYMENT_SELECT).map((key) => [key, row[key]]),
  ) as unknown as Parameters<typeof countReportedPayment>[0];
};

const counters = () =>
  db()
    .spendUsageCounter.rows.map((row) => ({
      scope: row.scope,
      scopeId: row.scopeId,
      period: row.period,
      periodStart: row.periodStart,
      amount: row.amount,
    }))
    .sort((a, b) =>
      `${a.scope}${a.period}`.localeCompare(`${b.scope}${b.period}`),
    );

const seedPolicy = (over: Record<string, unknown> = {}) =>
  db().spendingPolicy.seed({
    organizationId: ORG_ID,
    name: "Org budget",
    scope: "ORGANIZATION",
    network: "BASE_SEPOLIA",
    assetAddress: USDC,
    dailyLimit: "1000",
    alertThresholds: [50, 100],
    ...over,
  })[0] as Record<string, unknown>;

beforeEach(() => {
  db().reset();
  db().wallet.seed({
    organizationId: ORG_ID,
    address: PAYER,
    network: "BASE_SEPOLIA",
  });
});

describe("counting a reported payment", () => {
  it("counts a payment from the org's wallet into its ORGANIZATION and PAYER counters", async () => {
    const payment = report();

    expect(await countReportedPayment(payment, null, NOW)).toBe("reconciled");

    expect(counters()).toEqual([
      {
        scope: "ORGANIZATION",
        scopeId: ORG_ID,
        period: "DAY",
        periodStart: DAY,
        amount: "30",
      },
      {
        scope: "ORGANIZATION",
        scopeId: ORG_ID,
        period: "MONTH",
        periodStart: MONTH,
        amount: "30",
      },
      {
        scope: "PAYER",
        scopeId: PAYER,
        period: "DAY",
        periodStart: DAY,
        amount: "30",
      },
      {
        scope: "PAYER",
        scopeId: PAYER,
        period: "MONTH",
        periodStart: MONTH,
        amount: "30",
      },
    ]);
    expect(
      db().spendUsageCounter.rows.every(
        (row) =>
          row.organizationId === ORG_ID &&
          row.network === "BASE_SEPOLIA" &&
          row.assetKey === USDC,
      ),
    ).toBe(true);
    expect(db().spendUsagePayment.rows).toEqual([
      expect.objectContaining({
        organizationId: ORG_ID,
        paymentId: payment.id,
        payerAddress: PAYER,
        reqId: payment.reqId,
        amount: "30",
      }),
    ]);
    expect(db().payment.rows[0]).toMatchObject({
      reconciliationState: "RECONCILED",
      reconciledAt: NOW,
    });
  });

  it("counts a payment once, however often it is counted again", async () => {
    const payment = report();
    await countReportedPayment(payment, null, NOW);
    const once = counters();

    expect(await countReportedPayment(payment, null, NOW)).toBe("skipped");
    expect(counters()).toEqual(once);

    db().payment.rows[0].reconciliationState = "PENDING";
    expect(await countReportedPayment(payment, null, NOW)).toBe("reconciled");
    expect(counters()).toEqual(once);
    expect(db().spendUsagePayment.rows).toHaveLength(1);
  });

  it("adds a second payment on top of the first", async () => {
    await countReportedPayment(report(), null, NOW);
    await countReportedPayment(report({ amount: "12.5" }), null, NOW);

    expect(
      counters()
        .filter((row) => row.period === "DAY")
        .map((row) => row.amount),
    ).toEqual(["42.5", "42.5"]);
  });

  it("counts nothing for a wallet no organization owns, or a failed payment", async () => {
    expect(
      await countReportedPayment(report({ payerAddress: STRANGER }), null, NOW),
    ).toBe("reconciled");
    expect(
      await countReportedPayment(report({ status: "FAILED" }), null, NOW),
    ).toBe("reconciled");

    expect(db().spendUsageCounter.rows).toEqual([]);
    expect(db().spendUsagePayment.rows).toEqual([]);
  });
});

describe("usage of a policy", () => {
  it("gives an AGENT policy its agent's payer-wallet usage", async () => {
    db().agent.seed({
      id: AGENT_ID,
      organizationId: ORG_ID,
      payerWallet: { address: PAYER, network: "BASE_SEPOLIA" },
    });
    db().wallet.seed({
      organizationId: ORG_ID,
      address: STRANGER,
      network: "BASE_SEPOLIA",
    });
    await countReportedPayment(report(), null, NOW);
    await countReportedPayment(
      report({ payerAddress: STRANGER, amount: "5" }),
      null,
      NOW,
    );

    const usage = await readUsage(
      db().prisma as never,
      ORG_ID,
      "BASE_SEPOLIA",
      USDC,
      [
        { scope: "AGENT", agentId: AGENT_ID, network: "BASE_SEPOLIA" },
        { scope: "ORGANIZATION", agentId: null, network: "BASE_SEPOLIA" },
      ],
      NOW,
    );

    expect(
      usage({ scope: "AGENT", agentId: AGENT_ID, network: "BASE_SEPOLIA" }),
    ).toEqual({ day: toUnits("30"), month: toUnits("30") });
    expect(
      usage({ scope: "ORGANIZATION", agentId: null, network: "BASE_SEPOLIA" }),
    ).toEqual({ day: toUnits("35"), month: toUnits("35") });
  });

  it("gives an AGENT policy nothing when its agent pays on another network", async () => {
    db().agent.seed({
      id: AGENT_ID,
      organizationId: ORG_ID,
      payerWallet: { address: PAYER, network: "BASE" },
    });
    await countReportedPayment(report(), null, NOW);

    const usage = await readUsage(
      db().prisma as never,
      ORG_ID,
      "BASE_SEPOLIA",
      USDC,
      [{ scope: "AGENT", agentId: AGENT_ID, network: "BASE_SEPOLIA" }],
      NOW,
    );

    expect(
      usage({ scope: "AGENT", agentId: AGENT_ID, network: "BASE_SEPOLIA" }),
    ).toEqual({ day: 0n, month: 0n });
  });
});

describe("budget alerts", () => {
  it("raises one BUDGET_THRESHOLD alert per threshold and period", async () => {
    db().agent.seed({
      id: AGENT_ID,
      organizationId: ORG_ID,
      payerWallet: { address: PAYER, network: "BASE_SEPOLIA" },
    });
    const agentPolicy = seedPolicy({
      name: "Agent budget",
      scope: "AGENT",
      agentId: AGENT_ID,
      dailyLimit: "50",
    });
    seedPolicy();

    await countReportedPayment(report(), null, NOW);
    expect(db().financialAlert.rows).toEqual([
      expect.objectContaining({
        organizationId: ORG_ID,
        kind: "BUDGET_THRESHOLD",
        policyId: agentPolicy.id,
        dedupeKey: `budget:${agentPolicy.id}:daily:2026-11-27:50`,
        title: "Daily budget 50% used: Agent budget",
      }),
    ]);

    await countReportedPayment(report({ amount: "5" }), null, NOW);
    expect(db().financialAlert.rows).toHaveLength(1);

    await countReportedPayment(report({ amount: "20" }), null, NOW);
    expect(db().financialAlert.rows.map((row) => row.dedupeKey)).toEqual([
      `budget:${agentPolicy.id}:daily:2026-11-27:50`,
      `budget:${agentPolicy.id}:daily:2026-11-27:100`,
    ]);
    expect(db().financialAlert.rows[1]?.detail).toMatchObject({
      window: "daily",
      period: "2026-11-27",
      percent: 100,
      used: "55",
      limit: "50",
    });
  });

  it("raises the same threshold again in the next period", async () => {
    const policy = seedPolicy({ dailyLimit: "20" });
    const tomorrow = new Date("2026-11-28T09:00:00.000Z");

    await countReportedPayment(report(), null, NOW);
    await countReportedPayment(report({ createdAt: tomorrow }), null, tomorrow);

    expect(
      db()
        .financialAlert.rows.map((row) => row.dedupeKey)
        .filter((key) => String(key).endsWith(":100")),
    ).toEqual([
      `budget:${policy.id}:daily:2026-11-27:100`,
      `budget:${policy.id}:daily:2026-11-28:100`,
    ]);
  });

  it("raises no alert for a disabled or deleted policy", async () => {
    seedPolicy({ dailyLimit: "10", enabled: false });
    seedPolicy({ dailyLimit: "10", deletedAt: NOW });

    await countReportedPayment(report(), null, NOW);

    expect(db().financialAlert.rows).toEqual([]);
  });
});
