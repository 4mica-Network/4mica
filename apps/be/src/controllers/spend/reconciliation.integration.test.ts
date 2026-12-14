import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.INTEGRATION_DATABASE_URL;

type Db = typeof import("@4mica/db");
type Count = typeof import("./count");
type Payments = typeof import("@controllers/payments/repository");

describe.skipIf(!url)("payment reconciliation on real Postgres", () => {
  let db: Db["prisma"];
  let count: Count;
  let payments: Payments;
  const orgs: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = (await import("@4mica/db")).prisma;
    count = await import("./count");
    payments = await import("@controllers/payments/repository");
  });

  afterAll(async () => {
    if (!db) {
      return;
    }
    await db.spendUsageCounter.deleteMany({
      where: { organizationId: { in: orgs } },
    });
    await db.spendUsagePayment.deleteMany({
      where: { organizationId: { in: orgs } },
    });
    await db.payment.deleteMany({ where: { organizationId: { in: orgs } } });
    await db.wallet.deleteMany({ where: { organizationId: { in: orgs } } });
    await db.organization.deleteMany({ where: { id: { in: orgs } } });
    await db.$disconnect();
  });

  const address = () => `0x${randomBytes(20).toString("hex")}`;

  const seed = async () => {
    const org = await db.organization.create({ data: { name: "it" } });
    orgs.push(org.id);
    const payer = address();
    await db.wallet.create({
      data: {
        organizationId: org.id,
        label: "payer",
        address: payer,
        network: "BASE_SEPOLIA",
        verifiedAt: new Date(),
        verifiedChainId: 84532,
      },
    });
    return { orgId: org.id, payer, recipient: address() };
  };

  const report = (
    { orgId, payer, recipient }: Awaited<ReturnType<typeof seed>>,
    reqId: string,
    over: { amount: string; status?: "PENDING" | "SETTLED" | "FAILED" },
    verified = false,
  ) =>
    payments.reportPayment(
      orgId,
      {
        reqId,
        payerAddress: payer,
        recipientAddress: recipient,
        network: "BASE_SEPOLIA",
        amount: over.amount,
        status: over.status ?? "SETTLED",
        failureReason: over.status === "FAILED" ? "declined" : undefined,
      },
      { listingId: null, agentId: null },
      null,
      { decimals: 18, verified },
    );

  const counted = async (orgId: string) =>
    (
      await db.spendUsageCounter.findMany({
        where: { organizationId: orgId, period: "MONTH" },
        select: { scope: true, amount: true },
        orderBy: { scope: "asc" },
      })
    ).map((row) => [row.scope, row.amount.toFixed()]);

  const snapshot = (id: string) =>
    db.payment.findUniqueOrThrow({
      where: { id },
      select: count.REPORTED_PAYMENT_SELECT,
    });

  const state = async (id: string) =>
    (
      await db.payment.findUniqueOrThrow({
        where: { id },
        select: { reconciliationState: true },
      })
    ).reconciliationState;

  it("recounts a reconciled payment once a verified report corrects its amount", async () => {
    const seeded = await seed();
    const { orgId } = seeded;
    const reqId = `0x${randomBytes(8).toString("hex")}`;
    const first = await report(seeded, reqId, {
      amount: "10000000000000000",
    });
    if (first.kind === "conflict") {
      throw new Error(first.message);
    }
    expect(await count.countReportedPayment(first.row)).toBe("reconciled");
    expect(await counted(orgId)).toEqual([
      ["ORGANIZATION", "10000000000000000"],
      ["PAYER", "10000000000000000"],
    ]);

    const corrected = await report(seeded, reqId, { amount: "0.01" }, true);
    expect(corrected.kind).toBe("updated");
    expect(await state(first.row.id)).toBe("PENDING");

    expect(await count.countReportedPayment(await snapshot(first.row.id))).toBe(
      "reconciled",
    );
    expect(await counted(orgId)).toEqual([
      ["ORGANIZATION", "0.01"],
      ["PAYER", "0.01"],
    ]);

    await report(seeded, reqId, { amount: "0.01" }, true);
    expect(await state(first.row.id)).toBe("RECONCILED");
    expect(await count.countReportedPayment(await snapshot(first.row.id))).toBe(
      "skipped",
    );
    expect(await counted(orgId)).toEqual([
      ["ORGANIZATION", "0.01"],
      ["PAYER", "0.01"],
    ]);
  });

  it("does not re-queue reconciliation for a detail-only report", async () => {
    const seeded = await seed();
    const { orgId } = seeded;
    const reqId = `0x${randomBytes(8).toString("hex")}`;
    const first = await report(seeded, reqId, { amount: "1" });
    if (first.kind === "conflict") {
      throw new Error(first.message);
    }
    await count.countReportedPayment(first.row);

    await payments.reportPayment(
      orgId,
      {
        reqId,
        payerAddress: seeded.payer,
        recipientAddress: first.row.recipientAddress,
        network: "BASE_SEPOLIA",
        amount: "1",
        status: "SETTLED",
        txHash: `0x${"ab".repeat(32)}`,
      },
      { listingId: null, agentId: null },
    );

    expect(await state(first.row.id)).toBe("RECONCILED");
  });

  it("decides from the locked row, not the snapshot the worker selected", async () => {
    const seeded = await seed();
    const { orgId } = seeded;
    const reqId = `0x${randomBytes(8).toString("hex")}`;
    const first = await report(seeded, reqId, {
      amount: "5",
      status: "PENDING",
    });
    if (first.kind === "conflict") {
      throw new Error(first.message);
    }
    const stale = await snapshot(first.row.id);

    await report(seeded, reqId, { amount: "5", status: "FAILED" });

    expect(await count.countReportedPayment(stale)).toBe("reconciled");
    expect(await counted(orgId)).toEqual([]);
    expect(await count.countReportedPayment(await snapshot(first.row.id))).toBe(
      "skipped",
    );
    expect(await counted(orgId)).toEqual([]);
  });

  it("counts a payment once when two workers reconcile it at the same time", async () => {
    const seeded = await seed();
    const { orgId } = seeded;
    const reqId = `0x${randomBytes(8).toString("hex")}`;
    const first = await report(seeded, reqId, { amount: "7" });
    if (first.kind === "conflict") {
      throw new Error(first.message);
    }

    const outcomes = await Promise.all(
      Array.from({ length: 5 }, () => count.countReportedPayment(first.row)),
    );

    expect(outcomes.filter((o) => o === "reconciled")).toHaveLength(1);
    expect(outcomes.filter((o) => o === "skipped")).toHaveLength(4);
    expect(await counted(orgId)).toEqual([
      ["ORGANIZATION", "7"],
      ["PAYER", "7"],
    ]);
  });
});
