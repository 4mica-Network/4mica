import { type Prisma, prisma } from "@4mica/db";
import {
  REPORTED_PAYMENT_SELECT,
  type ReportedPayment,
} from "@controllers/spend/count";

export const duePayments = async (
  now: Date,
  limit: number,
): Promise<ReportedPayment[]> =>
  prisma.payment.findMany({
    where: { reconciliationState: "PENDING", reconcileAfter: { lte: now } },
    orderBy: [{ reconcileAfter: "asc" }, { id: "asc" }],
    take: limit,
    select: REPORTED_PAYMENT_SELECT,
  });

const REDEMPTION_GRACE_MS = 60_000;

const unredeemed = (now: Date): Prisma.PaymentWhereInput => ({
  status: "SETTLED",
  redeemedAt: null,
  OR: [{ couponCode: { not: null } }, { creditApplied: { not: null } }],
  updatedAt: { lte: new Date(now.getTime() - REDEMPTION_GRACE_MS) },
});

export interface DueRedemption {
  id: string;
  organizationId: string;
}

export const dueRedemptions = (
  now: Date,
  limit: number,
): Promise<DueRedemption[]> =>
  prisma.payment.findMany({
    where: unredeemed(now),
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: limit,
    select: { id: true, organizationId: true },
  });

export interface ReconciliationBacklog {
  pending: number;
  unresolved: number;
  oldestPendingSeconds: number | null;
  oldestUnresolvedSeconds: number | null;
  unredeemed: number;
}

export const reconciliationBacklog = async (
  now: Date,
): Promise<ReconciliationBacklog> => {
  const [rows, unredeemedCount] = await Promise.all([
    prisma.payment.groupBy({
      by: ["reconciliationState"],
      where: { reconciliationState: { in: ["PENDING", "UNRESOLVED"] } },
      _count: { _all: true },
      _min: { createdAt: true },
      orderBy: { reconciliationState: "asc" },
    }),
    prisma.payment.count({ where: unredeemed(now) }),
  ]);
  const of = (state: "PENDING" | "UNRESOLVED") => {
    const row = rows.find((entry) => entry.reconciliationState === state);
    const oldest = row?._min?.createdAt ?? null;
    return {
      count: (row?._count as { _all?: number } | undefined)?._all ?? 0,
      age: oldest
        ? Math.max(0, Math.round((now.getTime() - oldest.getTime()) / 1000))
        : null,
    };
  };
  const pending = of("PENDING");
  const unresolved = of("UNRESOLVED");
  return {
    pending: pending.count,
    unresolved: unresolved.count,
    oldestPendingSeconds: pending.age,
    oldestUnresolvedSeconds: unresolved.age,
    unredeemed: unredeemedCount,
  };
};
