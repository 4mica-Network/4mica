import {
  type PaymentNetwork,
  type PaymentStatus,
  type Prisma,
  prisma,
  type ReconciliationState,
} from "@4mica/db";
import type { EmailClient } from "@4mica/email-client";
import { notifyFinance } from "@controllers/finance-alerts/notify";
import {
  type AlertRow,
  raiseAlerts,
} from "@controllers/finance-alerts/repository";
import { appLogger } from "@logger/index";
import {
  budgetAlerts,
  budgetCrossings,
  loadPolicies,
  lockSpend,
} from "./budget";
import { readUsage, recountPayment } from "./usage";

type Db = Prisma.TransactionClient;

export interface ReportedPayment {
  id: string;
  reqId: string;
  network: PaymentNetwork;
  assetAddress: string | null;
  payerAddress: string;
  status: PaymentStatus;
}

export const REPORTED_PAYMENT_SELECT = {
  id: true,
  reqId: true,
  network: true,
  assetAddress: true,
  payerAddress: true,
  status: true,
} satisfies Prisma.PaymentSelect;

const MAX_ATTEMPTS = 8;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 3_600_000;

const claim = async (
  db: Pick<Db, "$queryRaw">,
  paymentId: string,
): Promise<{ state: ReconciliationState; status: PaymentStatus } | null> =>
  (
    await db.$queryRaw<{ state: ReconciliationState; status: PaymentStatus }[]>`
      SELECT reconciliation_state::text AS state, status::text AS status
        FROM payments
       WHERE id = ${paymentId}
         FOR UPDATE`
  )[0] ?? null;

const markCounted = (db: Pick<Db, "payment">, paymentId: string, now: Date) =>
  db.payment.updateMany({
    where: { id: paymentId },
    data: {
      reconciliationState: "RECONCILED",
      reconciledAt: now,
      reconcileError: null,
    },
  });

const recordFailure = async (
  paymentId: string,
  error: unknown,
  now: Date,
): Promise<ReconciliationState | null> => {
  const message = (
    error instanceof Error ? error.message : String(error)
  ).slice(0, 500);
  const rows = await prisma.$queryRaw<{ state: ReconciliationState }[]>`
    UPDATE payments
       SET reconcile_attempts = reconcile_attempts + 1,
           reconcile_error = ${message},
           reconcile_after = ${now}::timestamp
                           + LEAST(${BASE_DELAY_MS}::float8 * power(2, reconcile_attempts),
                                   ${MAX_DELAY_MS}::float8) * interval '1 millisecond',
           reconciliation_state = CASE
             WHEN reconcile_attempts + 1 >= ${MAX_ATTEMPTS}
             THEN 'UNRESOLVED'::"ReconciliationState"
             ELSE 'PENDING'::"ReconciliationState" END,
           updated_at = ${now}::timestamp
     WHERE id = ${paymentId}
       AND reconciliation_state <> 'RECONCILED'
 RETURNING reconciliation_state::text AS state`;
  return rows[0]?.state ?? null;
};

const ownersOfPayerWallet = async (
  db: Pick<Db, "wallet">,
  address: string,
  network: PaymentNetwork,
): Promise<string[]> => {
  const rows = await db.wallet.findMany({
    where: { address, network, status: "ACTIVE" },
    select: { organizationId: true },
  });
  return [...new Set(rows.map((row) => row.organizationId))].sort();
};

const countingOrgsOfPayment = async (
  db: Pick<Db, "wallet" | "spendUsagePayment">,
  payment: ReportedPayment,
): Promise<string[]> => {
  const [wallets, entries] = await Promise.all([
    db.wallet.findMany({
      where: { address: payment.payerAddress, network: payment.network },
      select: { organizationId: true },
    }),
    db.spendUsagePayment.findMany({
      where: { paymentId: payment.id },
      select: { organizationId: true },
    }),
  ]);
  return [
    ...new Set([...wallets, ...entries].map((row) => row.organizationId)),
  ].sort();
};

const countForOwner = async (
  tx: Db,
  orgId: string,
  payment: ReportedPayment,
  now: Date,
): Promise<AlertRow[]> => {
  await recountPayment(tx, orgId, payment);
  const policies = await loadPolicies(
    tx,
    orgId,
    payment.network,
    payment.assetAddress,
  );
  const usage = await readUsage(
    tx,
    orgId,
    payment.network,
    payment.assetAddress,
    policies,
    now,
  );
  return raiseAlerts(
    tx,
    budgetAlerts(orgId, budgetCrossings(policies, usage, now)),
  );
};

export type CountOutcome = "reconciled" | "skipped" | "failed" | "unresolved";

export const countReportedPayment = async (
  payment: ReportedPayment,
  email: EmailClient | null = null,
  now: Date = new Date(),
): Promise<CountOutcome> => {
  let raised: [string, AlertRow[]][] | null;
  try {
    raised = await prisma.$transaction(async (tx) => {
      const locked = await claim(tx, payment.id);
      if (!locked || locked.state === "RECONCILED") {
        return null;
      }
      const done: [string, AlertRow[]][] = [];
      const owners =
        locked.status === "FAILED"
          ? []
          : await ownersOfPayerWallet(
              tx,
              payment.payerAddress,
              payment.network,
            );
      const counting = await countingOrgsOfPayment(tx, payment);
      for (const orgId of [...new Set([...owners, ...counting])].sort()) {
        await lockSpend(tx, orgId, payment.network, payment.assetAddress);
        if (owners.includes(orgId)) {
          done.push([orgId, await countForOwner(tx, orgId, payment, now)]);
          continue;
        }
        await recountPayment(tx, orgId, payment);
      }
      await markCounted(tx, payment.id, now);
      return done;
    });
  } catch (error) {
    const state = await recordFailure(payment.id, error, now).catch(() => null);
    appLogger.error("Could not count a reported payment", {
      paymentId: payment.id,
      state,
      error,
    });
    return state === "UNRESOLVED" ? "unresolved" : "failed";
  }
  if (raised === null) {
    return "skipped";
  }
  for (const [orgId, alerts] of raised) {
    void notifyFinance(email, orgId, alerts);
  }
  return "reconciled";
};
