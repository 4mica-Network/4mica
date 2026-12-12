import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.INTEGRATION_DATABASE_URL;

type Db = typeof import("@4mica/db");
type Processor = typeof import("./processor");

describe.skipIf(!url)("benefit redemption recovery on real Postgres", () => {
  let db: Db["prisma"];
  let processor: Processor;
  const orgs: string[] = [];
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = (await import("@4mica/db")).prisma;
    processor = await import("./processor");
  });

  afterAll(async () => {
    if (!db) {
      return;
    }
    const where = { organizationId: { in: orgs } };
    await db.payment.deleteMany({ where });
    await db.customerCreditEntry.deleteMany({ where });
    await db.customerCoupon.deleteMany({ where });
    await db.customerPaymentIdentity.deleteMany({ where });
    await db.customer.deleteMany({ where });
    await db.organization.deleteMany({ where: { id: { in: orgs } } });
    await db.$disconnect();
  });

  const seedUnredeemedPayment = async () => {
    const org = await db.organization.create({ data: { name: "it" } });
    orgs.push(org.id);
    const payer = `0x${randomBytes(20).toString("hex")}`;
    const customer = await db.customer.create({
      data: { organizationId: org.id, name: "buyer" },
    });
    await db.customerPaymentIdentity.create({
      data: {
        organizationId: org.id,
        customerId: customer.id,
        type: "WALLET",
        network: "BASE_SEPOLIA",
        address: payer,
      },
    });
    await db.customerCoupon.create({
      data: {
        organizationId: org.id,
        customerId: customer.id,
        code: "WELCOME",
        kind: "PERCENT",
        value: "10",
      },
    });
    await db.customerCreditEntry.create({
      data: {
        organizationId: org.id,
        customerId: customer.id,
        kind: "ADJUSTMENT",
        amount: "5",
        reason: "grant",
      },
    });
    const payment = await db.payment.create({
      data: {
        organizationId: org.id,
        reqId: `0x${randomBytes(8).toString("hex")}`,
        payerAddress: payer,
        recipientAddress: `0x${randomBytes(20).toString("hex")}`,
        network: "BASE_SEPOLIA",
        amount: "1",
        status: "SETTLED",
        couponCode: "WELCOME",
        creditApplied: "2",
        reconciliationState: "RECONCILED",
      },
    });
    return { orgId: org.id, customerId: customer.id, paymentId: payment.id };
  };

  const sweep = () =>
    processor.runReconciliation({
      logger,
      now: () => new Date(Date.now() + 120_000),
      reconcile: vi.fn(async () => "skipped" as const),
    });

  it("redeems a settled payment's coupon and credit once, without another report", async () => {
    const { orgId, customerId, paymentId } = await seedUnredeemedPayment();

    await Promise.all([sweep(), sweep(), sweep()]);
    await sweep();

    const coupon = await db.customerCoupon.findFirstOrThrow({
      where: { organizationId: orgId, customerId },
      select: { timesRedeemed: true },
    });
    const credit = await db.customerCreditEntry.aggregate({
      where: { organizationId: orgId, customerId },
      _sum: { amount: true },
    });
    const payment = await db.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: { redeemedAt: true },
    });

    expect(coupon.timesRedeemed).toBe(1);
    expect(credit._sum.amount?.toFixed()).toBe("3");
    expect(payment.redeemedAt).not.toBeNull();
  });

  it("leaves a just-reported payment to the reporting request", async () => {
    const { paymentId } = await seedUnredeemedPayment();

    await processor.runReconciliation({
      logger,
      now: () => new Date(),
      reconcile: vi.fn(async () => "skipped" as const),
    });

    const payment = await db.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: { redeemedAt: true },
    });
    expect(payment.redeemedAt).toBeNull();
  });
});
