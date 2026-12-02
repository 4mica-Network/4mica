import { Button, Card, CopyButton } from "@4mica/ui";
import { useTranslation } from "react-i18next";
import { Navigate } from "react-router-dom";

export function Unavailable() {
  return <Navigate to="/settings" replace />;
}

export function OneTimeSecret({
  title,
  values,
  onDismiss,
  "data-testid": testId,
}: {
  title: string;
  values: { label: string; value: string; block?: boolean }[];
  onDismiss: () => void;
  "data-testid"?: string;
}) {
  const { t } = useTranslation();
  return (
    <Card className="border-warning/40 bg-warning/5" data-testid={testId}>
      <div className="flex flex-col gap-3">
        <div>
          <h4 className="font-semibold text-ink-strong text-sm">{title}</h4>
          <p className="mt-0.5 text-ink-muted text-xs">
            {t("security.secret.once")}
          </p>
        </div>
        {values.map((item) => (
          <div key={item.label} className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-subtle text-xs">{item.label}</span>
              <CopyButton
                value={item.value}
                labels={{
                  copy: t("security.copy"),
                  copied: t("security.copied"),
                }}
              />
            </div>
            {item.block ? (
              <pre className="max-h-64 overflow-auto rounded-md border border-overlay/15 bg-surface-deep px-3 py-2 font-mono text-ink-body text-xs">
                {item.value}
              </pre>
            ) : (
              <code className="select-all break-all rounded-md border border-overlay/15 bg-surface-deep px-3 py-2 font-mono text-ink-body text-xs">
                {item.value}
              </code>
            )}
          </div>
        ))}
        <div className="flex justify-end">
          <Button type="button" size="sm" intent="ghost" onClick={onDismiss}>
            {t("security.secret.dismiss")}
          </Button>
        </div>
      </div>
    </Card>
  );
}
