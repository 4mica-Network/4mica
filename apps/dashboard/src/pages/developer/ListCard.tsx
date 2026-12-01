import { Card } from "@4mica/ui";
import type { ReactNode } from "react";

export function ListCard({
  children,
  "data-testid": testId,
}: {
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      {children}
    </div>
  );
}

export function ListItem({
  title,
  tag,
  hint,
  actions,
  "data-testid": testId,
}: {
  title: ReactNode;
  tag?: ReactNode;
  hint: ReactNode;
  actions?: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <Card
      className="flex items-center justify-between gap-4 px-4 py-3"
      data-testid={testId}
    >
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium text-ink-strong text-sm">
            {title}
          </span>
          {tag}
        </div>
        <p className="mt-0.5 truncate text-ink-muted text-xs">{hint}</p>
      </div>
      {actions && (
        <div className="flex shrink-0 items-center gap-1">{actions}</div>
      )}
    </Card>
  );
}
