import {
  type UnitReport,
  type UsageUnit,
  unitsForMonth,
  verifyUnit,
} from "./repository";

interface Logger {
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}

export interface SpendUsageDeps {
  logger: Logger;
  now?: () => Date;
  repair?: boolean;
  orgId?: string | null;
  months?: Date[];
  shouldStop?: () => boolean;
  units?: (month: Date, orgId: string | null) => Promise<UsageUnit[]>;
  verify?: (
    unit: UsageUnit,
    options: { repair: boolean },
  ) => Promise<UnitReport>;
}

export interface SpendUsageSummary {
  units: number;
  drifted: number;
  counters: number;
  payments: number;
  failed: number;
  repaired: boolean;
}

const monthOf = (at: Date) =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));

export const recentMonths = (now: Date): Date[] => [
  monthOf(new Date(now.getTime() - 86_400_000)),
  monthOf(now),
];

export const runSpendUsageVerification = async (
  deps: SpendUsageDeps,
): Promise<SpendUsageSummary> => {
  const now = (deps.now ?? (() => new Date()))();
  const repair = deps.repair ?? true;
  const shouldStop = deps.shouldStop ?? (() => false);
  const units = deps.units ?? unitsForMonth;
  const verify = deps.verify ?? verifyUnit;
  const summary: SpendUsageSummary = {
    units: 0,
    drifted: 0,
    counters: 0,
    payments: 0,
    failed: 0,
    repaired: repair,
  };

  for (const month of [
    ...new Set((deps.months ?? recentMonths(now)).map((m) => m.getTime())),
  ].map((time) => new Date(time))) {
    for (const unit of await units(month, deps.orgId ?? null)) {
      if (shouldStop()) {
        break;
      }
      summary.units++;
      try {
        const report = await verify(unit, { repair });
        if (report.counters.length > 0 || report.payments > 0) {
          summary.drifted++;
          summary.counters += report.counters.length;
          summary.payments += report.payments;
          deps.logger.warn("spend usage: drift", {
            metric: "spend_usage_drift",
            orgId: unit.orgId,
            network: unit.network,
            assetAddress: unit.assetAddress,
            month: unit.month.toISOString().slice(0, 7),
            counters: report.counters.length,
            payments: report.payments,
            repaired: repair,
          });
        }
      } catch (error) {
        summary.failed++;
        deps.logger.error("spend usage: verification failed", {
          orgId: unit.orgId,
          network: unit.network,
          error,
        });
      }
    }
  }

  const log = summary.drifted > 0 ? deps.logger.warn : deps.logger.info;
  log.call(deps.logger, "spend usage: verified", {
    metric: "spend_usage_verification",
    ...summary,
  });
  return summary;
};
