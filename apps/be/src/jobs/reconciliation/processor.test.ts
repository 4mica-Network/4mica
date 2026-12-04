import { beforeEach, describe, expect, it, vi } from "vitest";

const { db } = vi.hoisted(() => ({
  db: {
    payment: { findMany: vi.fn(), groupBy: vi.fn(), count: vi.fn() },
  },
}));

vi.mock("@4mica/db", () => ({
  prisma: db,
  Prisma: { sql: vi.fn(), join: vi.fn() },
  disconnect: vi.fn(),
}));

const { runReconciliation } = await import("./processor");

const NOW = new Date("2026-12-02T12:00:00Z");
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const payment = (id: string) => ({
  id,
  reqId: `0x${id}`,
  network: "BASE_SEPOLIA",
  assetAddress: null,
  payerAddress: "0x1111111111111111111111111111111111111111",
  status: "SETTLED",
});

describe("payment reconciliation sweep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.payment.findMany
      .mockResolvedValueOnce([payment("a"), payment("b")])
      .mockResolvedValue([]);
    db.payment.groupBy.mockResolvedValue([]);
    db.payment.count.mockResolvedValue(0);
  });

  it("retries only pending payments that are due, oldest first", async () => {
    await runReconciliation({
      logger,
      now: () => NOW,
      reconcile: vi.fn(async () => "reconciled" as const),
    });

    expect(db.payment.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: { reconciliationState: "PENDING", reconcileAfter: { lte: NOW } },
      orderBy: [{ reconcileAfter: "asc" }, { id: "asc" }],
      take: 200,
      select: {
        id: true,
        reqId: true,
        network: true,
        assetAddress: true,
        payerAddress: true,
        status: true,
      },
    });
  });

  it("counts each outcome and keeps going past a failure", async () => {
    const reconcile = vi
      .fn()
      .mockResolvedValueOnce("failed")
      .mockResolvedValueOnce("unresolved");

    const summary = await runReconciliation({
      logger,
      now: () => NOW,
      reconcile,
    });

    expect(reconcile).toHaveBeenCalledTimes(2);
    expect(reconcile.mock.calls[0]?.[0]).toMatchObject({ id: "a" });
    expect(summary).toMatchObject({ failed: 1, unresolved: 1, reconciled: 0 });
    expect(logger.error).toHaveBeenCalledWith(
      "reconciliation: payment unresolved",
      { paymentId: "b" },
    );
  });

  it("logs the backlog as a metric and warns while anything is unresolved", async () => {
    db.payment.groupBy.mockResolvedValue([
      {
        reconciliationState: "PENDING",
        _count: { _all: 3 },
        _min: { createdAt: new Date(NOW.getTime() - 90_000) },
      },
      {
        reconciliationState: "UNRESOLVED",
        _count: { _all: 1 },
        _min: { createdAt: new Date(NOW.getTime() - 7_200_000) },
      },
    ]);

    const summary = await runReconciliation({
      logger,
      now: () => NOW,
      reconcile: vi.fn(async () => "skipped" as const),
    });

    expect(summary.backlog).toEqual({
      pending: 3,
      unresolved: 1,
      oldestPendingSeconds: 90,
      oldestUnresolvedSeconds: 7200,
      unredeemed: 0,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      "reconciliation: backlog",
      expect.objectContaining({
        metric: "payment_reconciliation_backlog",
        skipped: 2,
        pending: 3,
        unresolved: 1,
      }),
    );
  });

  it("stops between payments when asked", async () => {
    const reconcile = vi.fn(async () => "reconciled" as const);

    await runReconciliation({
      logger,
      now: () => NOW,
      shouldStop: () => reconcile.mock.calls.length > 0,
      reconcile,
    });

    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it("retries benefit redemption for settled payments left unredeemed", async () => {
    db.payment.findMany
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "p1", organizationId: "org1" },
        { id: "p2", organizationId: "org2" },
        { id: "p3", organizationId: "org3" },
      ]);
    db.payment.count.mockResolvedValue(1);
    const redeem = vi
      .fn()
      .mockResolvedValueOnce({ paymentId: "p1" })
      .mockRejectedValueOnce(new Error("could not serialize access"))
      .mockResolvedValueOnce(null);

    const summary = await runReconciliation({
      logger,
      now: () => NOW,
      reconcile: vi.fn(),
      redeem,
    });

    expect(db.payment.findMany.mock.calls[1]?.[0]).toMatchObject({
      where: {
        status: "SETTLED",
        redeemedAt: null,
        OR: [{ couponCode: { not: null } }, { creditApplied: { not: null } }],
        updatedAt: { lte: new Date(NOW.getTime() - 60_000) },
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    });
    expect(redeem.mock.calls).toEqual([
      ["org1", "p1"],
      ["org2", "p2"],
      ["org3", "p3"],
    ]);
    expect(summary).toMatchObject({ redeemed: 1, redemptionFailed: 1 });
    expect(summary.backlog.unredeemed).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(
      "reconciliation: benefit redemption failed",
      expect.objectContaining({ paymentId: "p2" }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "reconciliation: backlog",
      expect.objectContaining({ unredeemed: 1, redemptionFailed: 1 }),
    );
  });
});
