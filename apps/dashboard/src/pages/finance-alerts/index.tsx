import { fetchAlerts, selectAlerts, setAlertFilters } from "@stores/finance";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { selectCan } from "@stores/organization/selector";
import { PERMISSION } from "@stores/organization/type";
import { BellRing } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { AlertRow } from "@/components/Finance/AlertRow";
import { FinancePage } from "@/components/Finance/FinancePage";
import { ListState } from "@/components/Finance/ListState";
import { LoadMore } from "@/components/Finance/LoadMore";
import { ListToolbar } from "@/components/ListToolbar";

export function FinanceAlerts() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const alerts = useAppSelector(selectAlerts);
  const canManage = useAppSelector(selectCan(PERMISSION.FINANCE_MANAGE));

  useEffect(() => {
    dispatch(fetchAlerts());
  }, [dispatch]);

  const filter = (acknowledged: string) => {
    dispatch(setAlertFilters({ acknowledged }));
    dispatch(fetchAlerts());
  };

  return (
    <FinancePage
      titleKey="finance.alerts.title"
      descriptionKey="finance.alerts.description"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4">
        <ListToolbar>
          <ListToolbar.Filters>
            <ListToolbar.Filter
              label={t("finance.filter.status")}
              value={alerts.filters.acknowledged}
              options={[
                { value: "false", title: t("finance.alerts.open") },
                { value: "true", title: t("finance.alerts.acknowledged") },
                { value: "", title: t("finance.filter.allStatuses") },
              ]}
              onChange={filter}
              data-testid="alert-status-filter"
            />
          </ListToolbar.Filters>
        </ListToolbar>

        <ListState
          status={alerts.status}
          error={alerts.error}
          isEmpty={alerts.items.length === 0}
          empty={{
            icon: <BellRing className="h-5 w-5" />,
            title: t("finance.alerts.emptyTitle"),
            description: t("finance.alerts.emptyDescription"),
          }}
          onRetry={() => dispatch(fetchAlerts())}
          data-testid="alerts"
        >
          <div
            className="divide-y divide-overlay/10 overflow-hidden rounded-lg border border-overlay/10"
            data-testid="alerts-list"
          >
            {alerts.items.map((alert) => (
              <AlertRow key={alert.id} alert={alert} canManage={canManage} />
            ))}
          </div>
        </ListState>

        <LoadMore
          visible={alerts.status === "loaded" && Boolean(alerts.nextCursor)}
          loading={alerts.isLoadingMore}
          onClick={() => dispatch(fetchAlerts({ append: true }))}
          data-testid="alerts-load-more"
        />
      </div>
    </FinancePage>
  );
}
