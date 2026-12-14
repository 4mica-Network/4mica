import { trimAmount } from "@4mica/rules";
import { Card, cn } from "@4mica/ui";
import type { SpendingPolicy } from "@stores/finance/type";
import { useTranslation } from "react-i18next";
import { assetSymbol } from "@/components/Finance/token";
import { Masked } from "@/components/Masked";

const usagePercent = (spent: string, limit: string): number => {
  const ceiling = Number(limit);
  return ceiling > 0
    ? Math.min(Math.round((Number(spent) / ceiling) * 100), 999)
    : 0;
};

function UsageCard({
  label,
  spent,
  limit,
  symbol,
  testId,
}: {
  label: string;
  spent: string;
  limit: string;
  symbol: string;
  testId: string;
}) {
  const { t } = useTranslation();
  const percent = usagePercent(spent, limit);
  const over = percent >= 100;
  return (
    <Card className="flex flex-col gap-3" data-testid={testId}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-ink-muted text-xs">{label}</span>
        <span className="text-ink-subtle text-xs tabular-nums">
          {Math.min(percent, 999)}%
        </span>
      </div>
      <span className="font-semibold text-ink-strong text-lg tabular-nums">
        <Masked>
          {t("finance.policy.usageOf", {
            spent: trimAmount(spent),
            limit: trimAmount(limit),
            symbol,
          })}
        </Masked>
      </span>
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-overlay/10"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(percent, 100)}
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width]",
            over ? "bg-danger" : percent >= 80 ? "bg-warning" : "bg-brand",
          )}
          style={{ width: `${Math.min(percent, 100)}%` }}
        />
      </div>
    </Card>
  );
}

export function UsageCards({ policy }: { policy: SpendingPolicy }) {
  const { t } = useTranslation();
  if (!policy.dailyLimit && !policy.monthlyLimit) {
    return null;
  }
  const symbol = policy.network
    ? assetSymbol(policy.network, policy.assetAddress)
    : "";
  const usage = policy.usage;

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {policy.dailyLimit && (
        <UsageCard
          label={t("finance.policy.today")}
          spent={usage?.spentToday ?? "0"}
          limit={policy.dailyLimit}
          symbol={symbol}
          testId={`policy-usage-daily-${policy.id}`}
        />
      )}
      {policy.monthlyLimit && (
        <UsageCard
          label={t("finance.policy.thisMonth")}
          spent={usage?.spentThisMonth ?? "0"}
          limit={policy.monthlyLimit}
          symbol={symbol}
          testId={`policy-usage-monthly-${policy.id}`}
        />
      )}
    </div>
  );
}
