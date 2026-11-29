import { type PaymentNetwork, type Prisma, prisma } from "@4mica/db";
import { writeAudit } from "@controllers/audit/repository";
import { coversPaymentSql } from "@controllers/spend/matching";
import { lockSpend } from "@controllers/spend/repository";
import { assetKeyOf } from "@controllers/spend/usage";
import { fromUnits, toUnits } from "@utils/units";

type Db = Prisma.TransactionClient;

export interface UsageUnit {
  orgId: string;
  network: PaymentNetwork;
  assetAddress: string | null;
  month: Date;
}

interface CounterRow {
  scope: string;
  scopeId: string;
  period: string;
  periodStart: Date;
  amount: Prisma.Decimal | string;
  reserved: Prisma.Decimal | string;
}

interface EntryRow {
  payerAddress: string;
  reqId: string;
  paymentId: string;
  amount: Prisma.Decimal | string;
  countedAt: Date;
}

export interface CounterDrift {
  scope: string;
  scopeId: string;
  period: string;
  periodStart: string;
  stored: { amount: string; reserved: string };
  expected: { amount: string; reserved: string };
}

export interface UnitReport {
  unit: UsageUnit;
  counters: CounterDrift[];
  payments: number;
}

const nextMonth = (month: Date) =>
  new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1));

export const unitsForMonth = async (
  month: Date,
  orgId: string | null = null,
): Promise<UsageUnit[]> => {
  const end = nextMonth(month);
  const rows = await prisma.$queryRaw<
    { orgId: string; network: PaymentNetwork; assetKey: string }[]
  >`
    SELECT DISTINCT organization_id AS "orgId", network, asset_key AS "assetKey"
      FROM (
        SELECT organization_id, network, asset_key
          FROM spend_usage_counters
         WHERE period = 'MONTH' AND period_start = ${month}
        UNION ALL
        SELECT organization_id, network, COALESCE(asset_address, 'native')
          FROM spend_authorizations
         WHERE committed_at >= ${month} AND committed_at < ${end}
           AND status IN ('RESERVED', 'PENDING_APPROVAL', 'CONSUMED')
        UNION ALL
        SELECT w.organization_id, p.network, COALESCE(p.asset_address, 'native')
          FROM payments p
          JOIN wallets w ON w.address = p.payer_address AND w.network = p.network
         WHERE p.created_at >= ${month} AND p.created_at < ${end}
           AND p.status <> 'FAILED'
      ) u
     WHERE ${orgId}::text IS NULL OR organization_id = ${orgId}
     ORDER BY 1, 2, 3`;
  return rows.map((row) => ({
    orgId: row.orgId,
    network: row.network,
    assetAddress: row.assetKey === "native" ? null : row.assetKey,
    month,
  }));
};

const expectedEntries = (db: Db, unit: UsageUnit): Promise<EntryRow[]> => {
  const end = nextMonth(unit.month);
  return db.$queryRaw<EntryRow[]>`
    SELECT c.payer_address AS "payerAddress", c.req_id AS "reqId",
           c.id AS "paymentId", c.amount, c.created_at AS "countedAt"
      FROM (
        SELECT p.id, p.payer_address, p.req_id, p.amount, p.created_at,
               ROW_NUMBER() OVER (PARTITION BY p.payer_address, p.req_id
                                  ORDER BY p.created_at, p.id) AS rank
          FROM payments p
         WHERE p.network = ${unit.network}::"PaymentNetwork"
           AND p.asset_address IS NOT DISTINCT FROM ${unit.assetAddress}::varchar
           AND p.status <> 'FAILED'
           AND p.payer_address IN (
                 SELECT address FROM wallets
                  WHERE organization_id = ${unit.orgId}
                    AND network = ${unit.network}::"PaymentNetwork")
           AND (p.payer_address, p.req_id) IN (
                 SELECT payer_address, req_id FROM payments
                  WHERE network = ${unit.network}::"PaymentNetwork"
                    AND asset_address IS NOT DISTINCT FROM ${unit.assetAddress}::varchar
                    AND created_at >= ${unit.month} AND created_at < ${end})
           AND NOT EXISTS (
                 SELECT 1 FROM spend_authorizations a
                  WHERE a.organization_id = ${unit.orgId}
                    AND a.status IN ('RESERVED', 'PENDING_APPROVAL', 'CONSUMED')
                    AND ${coversPaymentSql()})
      ) c
     WHERE c.rank = 1 AND c.created_at >= ${unit.month} AND c.created_at < ${end}`;
};

const expectedCounters = (db: Db, unit: UsageUnit): Promise<CounterRow[]> => {
  const end = nextMonth(unit.month);
  return db.$queryRaw<CounterRow[]>`
    WITH entries AS (
      SELECT c.payer_address, c.amount, c.created_at
        FROM (
          SELECT p.payer_address, p.amount, p.created_at,
                 ROW_NUMBER() OVER (PARTITION BY p.payer_address, p.req_id
                                    ORDER BY p.created_at, p.id) AS rank
            FROM payments p
           WHERE p.network = ${unit.network}::"PaymentNetwork"
             AND p.asset_address IS NOT DISTINCT FROM ${unit.assetAddress}::varchar
             AND p.status <> 'FAILED'
             AND p.payer_address IN (
                   SELECT address FROM wallets
                    WHERE organization_id = ${unit.orgId}
                      AND network = ${unit.network}::"PaymentNetwork")
             AND (p.payer_address, p.req_id) IN (
                   SELECT payer_address, req_id FROM payments
                    WHERE network = ${unit.network}::"PaymentNetwork"
                      AND asset_address IS NOT DISTINCT FROM ${unit.assetAddress}::varchar
                      AND created_at >= ${unit.month} AND created_at < ${end})
             AND NOT EXISTS (
                   SELECT 1 FROM spend_authorizations a
                    WHERE a.organization_id = ${unit.orgId}
                      AND a.status IN ('RESERVED', 'PENDING_APPROVAL', 'CONSUMED')
                      AND ${coversPaymentSql()})
        ) c
       WHERE c.rank = 1 AND c.created_at >= ${unit.month} AND c.created_at < ${end}
    ), contributions AS (
      SELECT s.scope, s.scope_id, a.amount,
             CASE WHEN a.status = 'CONSUMED' THEN 0 ELSE a.amount END AS reserved,
             a.committed_at AS at
        FROM spend_authorizations a
       CROSS JOIN LATERAL (VALUES ('ORGANIZATION', a.organization_id),
                                  ('PROJECT', a.project_id),
                                  ('AGENT', a.agent_id),
                                  ('API_KEY', COALESCE(a.issued_by_key_id, a.api_key_id))) AS s(scope, scope_id)
       WHERE a.organization_id = ${unit.orgId}
         AND a.network = ${unit.network}::"PaymentNetwork"
         AND a.asset_address IS NOT DISTINCT FROM ${unit.assetAddress}::varchar
         AND a.status IN ('RESERVED', 'PENDING_APPROVAL', 'CONSUMED')
         AND a.committed_at >= ${unit.month} AND a.committed_at < ${end}
         AND s.scope_id IS NOT NULL
      UNION ALL
      SELECT s.scope, s.scope_id, e.amount, 0, e.created_at
        FROM entries e
       CROSS JOIN LATERAL (VALUES ('ORGANIZATION', ${unit.orgId}::text),
                                  ('PAYER', e.payer_address)) AS s(scope, scope_id)
    )
    SELECT c.scope, c.scope_id AS "scopeId", per.period, per.start AS "periodStart",
           SUM(c.amount) AS amount, SUM(c.reserved) AS reserved
      FROM contributions c
     CROSS JOIN LATERAL (VALUES ('DAY', date_trunc('day', c.at)),
                                ('MONTH', date_trunc('month', c.at))) AS per(period, start)
     GROUP BY 1, 2, 3, 4`;
};

const storedCounters = (db: Db, unit: UsageUnit): Promise<CounterRow[]> =>
  db.$queryRaw<CounterRow[]>`
    SELECT scope::text AS scope, scope_id AS "scopeId", period::text AS period,
           period_start AS "periodStart", amount, reserved
      FROM spend_usage_counters
     WHERE organization_id = ${unit.orgId}
       AND network = ${unit.network}::"PaymentNetwork"
       AND asset_key = ${assetKeyOf(unit.assetAddress)}
       AND period_start >= ${unit.month} AND period_start < ${nextMonth(unit.month)}`;

const storedEntries = (db: Db, unit: UsageUnit): Promise<EntryRow[]> =>
  db.$queryRaw<EntryRow[]>`
    SELECT payer_address AS "payerAddress", req_id AS "reqId",
           payment_id AS "paymentId", amount, counted_at AS "countedAt"
      FROM spend_usage_payments
     WHERE organization_id = ${unit.orgId}
       AND network = ${unit.network}::"PaymentNetwork"
       AND asset_key = ${assetKeyOf(unit.assetAddress)}
       AND counted_at >= ${unit.month} AND counted_at < ${nextMonth(unit.month)}`;

const counterKey = (row: CounterRow) =>
  `${row.scope}|${row.scopeId}|${row.period}|${row.periodStart.getTime()}`;

const entryKey = (row: EntryRow) =>
  `${row.payerAddress}|${row.reqId}|${row.paymentId}|${toUnits(row.amount)}|${row.countedAt.getTime()}`;

const counterDrift = (
  stored: CounterRow[],
  expected: CounterRow[],
): CounterDrift[] => {
  const zero = { amount: "0", reserved: "0" };
  const values = (row: CounterRow | undefined) =>
    row
      ? {
          amount: fromUnits(toUnits(row.amount)),
          reserved: fromUnits(toUnits(row.reserved)),
        }
      : zero;
  const storedBy = new Map(stored.map((row) => [counterKey(row), row]));
  const expectedBy = new Map(expected.map((row) => [counterKey(row), row]));
  const drift: CounterDrift[] = [];
  for (const key of new Set([...storedBy.keys(), ...expectedBy.keys()])) {
    const before = values(storedBy.get(key));
    const after = values(expectedBy.get(key));
    if (before.amount !== after.amount || before.reserved !== after.reserved) {
      const row = (storedBy.get(key) ?? expectedBy.get(key)) as CounterRow;
      drift.push({
        scope: row.scope,
        scopeId: row.scopeId,
        period: row.period,
        periodStart: row.periodStart.toISOString(),
        stored: before,
        expected: after,
      });
    }
  }
  return drift;
};

const entryDrift = (stored: EntryRow[], expected: EntryRow[]) => {
  const have = new Set(stored.map(entryKey));
  const want = new Set(expected.map(entryKey));
  return (
    [...have].filter((key) => !want.has(key)).length +
    [...want].filter((key) => !have.has(key)).length
  );
};

const repair = async (
  db: Db,
  unit: UsageUnit,
  counters: CounterRow[],
  entries: EntryRow[],
) => {
  const assetKey = assetKeyOf(unit.assetAddress);
  const end = nextMonth(unit.month);
  await db.spendUsageCounter.deleteMany({
    where: {
      organizationId: unit.orgId,
      network: unit.network,
      assetKey,
      periodStart: { gte: unit.month, lt: end },
    },
  });
  if (counters.length > 0) {
    await db.spendUsageCounter.createMany({
      data: counters.map((row) => ({
        organizationId: unit.orgId,
        scope: row.scope as never,
        scopeId: row.scopeId,
        network: unit.network,
        assetKey,
        period: row.period as never,
        periodStart: row.periodStart,
        amount: fromUnits(toUnits(row.amount)),
        reserved: fromUnits(toUnits(row.reserved)),
      })),
    });
  }
  await db.spendUsagePayment.deleteMany({
    where: {
      organizationId: unit.orgId,
      network: unit.network,
      assetKey,
      OR: [
        { countedAt: { gte: unit.month, lt: end } },
        ...entries.map((row) => ({
          payerAddress: row.payerAddress,
          reqId: row.reqId,
        })),
      ],
    },
  });
  if (entries.length > 0) {
    await db.spendUsagePayment.createMany({
      data: entries.map((row) => ({
        organizationId: unit.orgId,
        network: unit.network,
        assetKey,
        payerAddress: row.payerAddress,
        reqId: row.reqId,
        paymentId: row.paymentId,
        amount: fromUnits(toUnits(row.amount)),
        countedAt: row.countedAt,
      })),
    });
  }
};

const DRIFT_SAMPLE = 50;

export const verifyUnit = (
  unit: UsageUnit,
  options: { repair: boolean },
): Promise<UnitReport> =>
  prisma.$transaction(
    async (tx) => {
      await lockSpend(tx, unit.orgId, unit.network, unit.assetAddress);
      const [stored, expected, have, want] = await Promise.all([
        storedCounters(tx, unit),
        expectedCounters(tx, unit),
        storedEntries(tx, unit),
        expectedEntries(tx, unit),
      ]);
      const report: UnitReport = {
        unit,
        counters: counterDrift(stored, expected),
        payments: entryDrift(have, want),
      };
      if (
        options.repair &&
        (report.counters.length > 0 || report.payments > 0)
      ) {
        await repair(tx, unit, expected, want);
        await writeAudit(tx, {
          orgId: unit.orgId,
          action: "spend.usage_repaired",
          targetType: "spend_usage",
          targetId: `${unit.network}:${assetKeyOf(unit.assetAddress)}:${unit.month.toISOString().slice(0, 7)}`,
          metadata: {
            network: unit.network,
            assetAddress: unit.assetAddress,
            month: unit.month.toISOString().slice(0, 7),
            counters: report.counters.length,
            payments: report.payments,
            drift: report.counters.slice(0, DRIFT_SAMPLE),
          } as unknown as Prisma.InputJsonValue,
        });
      }
      return report;
    },
    { timeout: 600_000, maxWait: 30_000 },
  );
