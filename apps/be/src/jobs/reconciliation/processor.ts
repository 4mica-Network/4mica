import type { EmailClient } from "@4mica/email-client";
import { redeemPaymentBenefits } from "@controllers/customers/repository";
import {
  type CountOutcome,
  countReportedPayment,
  type ReportedPayment,
} from "@controllers/spend/count";
import {
  duePayments,
  dueRedemptions,
  type ReconciliationBacklog,
  reconciliationBacklog,
} from "./repository";

interface Logger {
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}

export interface ReconciliationDeps {
  logger: Logger;
  email?: EmailClient | null;
  now?: () => Date;
  shouldStop?: () => boolean;
  batch?: number;
  reconcile?: (
    payment: ReportedPayment,
    email: EmailClient | null,
    now: Date,
  ) => Promise<CountOutcome>;
  redeem?: (orgId: string, paymentId: string) => Promise<unknown>;
}

export type ReconciliationSummary = Record<CountOutcome, number> & {
  redeemed: number;
  redemptionFailed: number;
  backlog: ReconciliationBacklog;
};

const BATCH = 200;

export const runReconciliation = async (
  deps: ReconciliationDeps,
): Promise<ReconciliationSummary> => {
  const now = deps.now ?? (() => new Date());
  const shouldStop = deps.shouldStop ?? (() => false);
  const reconcile = deps.reconcile ?? countReportedPayment;
  const counts: Record<CountOutcome, number> = {
    reconciled: 0,
    skipped: 0,
    failed: 0,
    unresolved: 0,
  };

  for (const payment of await duePayments(now(), deps.batch ?? BATCH)) {
    if (shouldStop()) {
      break;
    }
    const outcome = await reconcile(payment, deps.email ?? null, now());
    counts[outcome]++;
    if (outcome === "unresolved") {
      deps.logger.error("reconciliation: payment unresolved", {
        paymentId: payment.id,
      });
    }
  }

  const redeem = deps.redeem ?? redeemPaymentBenefits;
  let redeemed = 0;
  let redemptionFailed = 0;
  for (const due of await dueRedemptions(now(), deps.batch ?? BATCH)) {
    if (shouldStop()) {
      break;
    }
    try {
      if (await redeem(due.organizationId, due.id)) {
        redeemed++;
      }
    } catch (error) {
      redemptionFailed++;
      deps.logger.error("reconciliation: benefit redemption failed", {
        paymentId: due.id,
        error,
      });
    }
  }

  const backlog = await reconciliationBacklog(now());
  const log =
    backlog.unresolved > 0 || backlog.unredeemed > 0
      ? deps.logger.warn
      : deps.logger.info;
  log.call(deps.logger, "reconciliation: backlog", {
    metric: "payment_reconciliation_backlog",
    ...counts,
    redeemed,
    redemptionFailed,
    ...backlog,
  });

  return { ...counts, redeemed, redemptionFailed, backlog };
};
