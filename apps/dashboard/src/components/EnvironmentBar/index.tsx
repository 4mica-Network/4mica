import { cn } from "@4mica/ui";
import { switchEnvironment } from "@stores/environment/actions";
import { selectEnvironment } from "@stores/environment/selector";
import { ENVIRONMENTS, type Environment } from "@stores/environment/type";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { selectActiveOrganizationId } from "@stores/organization/selector";
import { FlaskConical, Radio } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLeaveDetail } from "./useLeaveDetail";

const ICONS = { sandbox: FlaskConical, production: Radio };

function EnvironmentSwitch({ environment }: { environment: Environment }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const leaveDetail = useLeaveDetail();
  const isProduction = environment === "production";

  const choose = (next: Environment) => {
    if (next === environment) {
      return;
    }
    leaveDetail();
    dispatch(switchEnvironment(next));
  };

  return (
    <fieldset
      aria-label={t("environment.label")}
      className={cn(
        "m-0 flex gap-0.5 rounded-md border p-0.5",
        isProduction
          ? "border-warning/40 bg-warning/5"
          : "border-overlay/10 bg-overlay/5",
      )}
    >
      {ENVIRONMENTS.map((value) => {
        const active = value === environment;
        const Icon = ICONS[value];
        return (
          <button
            key={value}
            type="button"
            aria-pressed={active}
            onClick={() => choose(value)}
            className={cn(
              "flex items-center gap-1 rounded px-2 py-0.5 font-medium text-2xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-overlay/60",
              active && value === "production"
                ? "bg-warning text-surface-deep shadow-sm"
                : active
                  ? "bg-overlay/10 text-ink-strong shadow-sm"
                  : "text-ink-subtle hover:text-ink-body",
            )}
            data-testid={`environment-${value}`}
          >
            <Icon aria-hidden="true" className="h-3 w-3" />
            {t(`environment.${value}`)}
          </button>
        );
      })}
    </fieldset>
  );
}

export function EnvironmentBar() {
  const { t } = useTranslation();
  const environment = useAppSelector(selectEnvironment);
  const organizationId = useAppSelector(selectActiveOrganizationId);

  if (!organizationId) {
    return null;
  }

  const isProduction = environment === "production";

  return (
    <div
      className={cn(
        "sticky top-0 z-20 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b px-4 py-1 text-xs",
        isProduction
          ? "border-warning/40 bg-warning/10 text-warning"
          : "border-overlay/10 border-dashed bg-overlay/5 text-ink-muted",
      )}
      data-testid="environment-bar"
    >
      <span className="flex items-center gap-2">
        {isProduction ? (
          <span className="rounded-full bg-warning px-2 py-0.5 font-semibold text-2xs text-surface-deep uppercase tracking-wide">
            {t("environment.production")}
          </span>
        ) : (
          <FlaskConical aria-hidden="true" className="h-3.5 w-3.5" />
        )}
        {t(
          isProduction ? "environment.productionBar" : "environment.sandboxBar",
        )}
      </span>
      <EnvironmentSwitch environment={environment} />
    </div>
  );
}
