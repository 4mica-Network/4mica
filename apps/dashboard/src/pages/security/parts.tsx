import { CopyButton, cn, Switch } from "@4mica/ui";
import { useCopyToClipboard } from "@4mica/ui/hooks";
import { Check, Copy } from "lucide-react";
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";

export function ToggleRow({
  title,
  description,
  checked,
  disabled,
  onToggle,
  extra,
  "data-testid": testId,
}: {
  title: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: (on: boolean) => void;
  extra?: ReactNode;
  "data-testid": string;
}) {
  const descriptionId = useId();
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="font-medium text-ink-strong text-sm">{title}</p>
        {description && (
          <p id={descriptionId} className="mt-0.5 text-ink-muted text-xs">
            {description}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {extra}
        <Switch
          aria-label={title}
          aria-describedby={description ? descriptionId : undefined}
          initialState={checked}
          disabled={disabled}
          onToggle={onToggle}
          data-testid={testId}
        />
      </div>
    </div>
  );
}

export function CopyValue({ label, value }: { label: string; value: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
      <span className="w-24 shrink-0 text-ink-muted text-xs">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md bg-surface-deep px-2 py-1 font-mono text-ink-body text-xs">
          {value}
        </code>
        <CopyButton
          value={value}
          hideLabel
          labels={{ copy: t("security.copy"), copied: t("security.copied") }}
        />
      </div>
    </div>
  );
}

function CopyCell({ value }: { value: string }) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyToClipboard();
  const Icon = copied ? Check : Copy;
  return (
    <button
      type="button"
      title={value}
      onClick={() => void copy(value)}
      className="group -mx-2 flex w-[calc(100%+1rem)] min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-ink-strong text-sm outline-none transition-colors hover:bg-overlay/5 focus-visible:ring-1 focus-visible:ring-overlay/60"
    >
      <span className="min-w-0 flex-1 truncate">{value}</span>
      <span className="sr-only">
        {copied ? t("security.copied") : t("security.copy")}
      </span>
      <Icon
        aria-hidden="true"
        className={cn(
          "h-3.5 w-3.5 shrink-0 transition-opacity",
          copied
            ? "text-success opacity-100"
            : "text-ink-subtle opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
        )}
      />
    </button>
  );
}

export function DnsRecord({
  type,
  name,
  value,
  note,
  "data-testid": testId,
}: {
  type: string;
  name: string;
  value: string;
  note?: ReactNode;
  "data-testid"?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <div className="overflow-hidden rounded-lg border border-overlay/10">
        <table className="w-full table-fixed text-left">
          <colgroup>
            <col className="w-20" />
            <col className="w-[38%]" />
            <col />
          </colgroup>
          <thead className="bg-overlay/5 text-ink-muted text-xs">
            <tr>
              <th scope="col" className="px-4 py-2 font-medium">
                {t("security.domains.recordType")}
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                {t("security.domains.recordName")}
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                {t("security.domains.recordValue")}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-overlay/10 border-t">
              <td className="px-4 py-1.5 font-mono text-ink-strong text-sm">
                {type}
              </td>
              <td className="px-4 py-1.5">
                <CopyCell value={name} />
              </td>
              <td className="px-4 py-1.5">
                <CopyCell value={value} />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {note}
    </div>
  );
}

export function Inset({
  children,
  "data-testid": testId,
}: {
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <div
      className="flex flex-col gap-2 rounded-lg bg-overlay/5 p-3"
      data-testid={testId}
    >
      {children}
    </div>
  );
}
