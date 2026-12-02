import { Avatar, Button, cn, EmptyState, InputField } from "@4mica/ui";
import { exportAuditLog } from "@api/exports";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { selectCan } from "@stores/organization/selector";
import { PERMISSION } from "@stores/organization/type";
import { selectProjects } from "@stores/project/selector";
import {
  fetchAuditLog,
  fetchMembers,
  selectAuditLog,
  selectMembers,
  setAuditFilters,
} from "@stores/team";
import { INITIAL_AUDIT_FILTERS } from "@stores/team/reducer";
import { auditParams } from "@stores/team/saga";
import type { AuditFilters, AuditLogItem } from "@stores/team/type";
import { formatDateTime } from "@utils/format";
import { useDebounceEffect } from "ahooks";
import { ChevronDown, Lock, ScrollText, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExportCsvButton } from "@/components/ExportCsv";
import { TextInput } from "@/components/form";
import { ListCard } from "@/components/ListCard";
import { ListToolbar } from "@/components/ListToolbar";
import { RetryState } from "@/components/LoadFailure";
import { SectionCard } from "@/components/layout";
import { PageSpinner } from "@/components/PageSpinner";
import { SettingsPage } from "@/components/SettingsPage";
import { readableAction, relativeTime } from "./format";

const ADVANCED: (keyof AuditFilters)[] = [
  "actionPrefix",
  "targetType",
  "targetId",
  "from",
  "to",
];

const isFiltered = (filters: AuditFilters) =>
  (Object.keys(INITIAL_AUDIT_FILTERS) as (keyof AuditFilters)[]).some(
    (key) => filters[key] !== INITIAL_AUDIT_FILTERS[key],
  );

function useActorName(item: AuditLogItem) {
  const { t } = useTranslation();
  return item.actor
    ? item.actor.name || item.actor.username || ""
    : item.actorApiKeyId
      ? t("auditLog.actor.apiKey")
      : t("auditLog.actor.system");
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-4">
      <dt className="shrink-0 text-ink-muted">{label}</dt>
      <dd className="min-w-0 truncate text-right text-ink-body">{children}</dd>
    </div>
  );
}

function AuditEvent({ item }: { item: AuditLogItem }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const actor = useActorName(item);
  const target = [item.targetType, item.targetId].filter(Boolean).join(" · ");

  return (
    <div data-testid={`audit-row-${item.id}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none transition-colors hover:bg-overlay/5 focus-visible:ring-1 focus-visible:ring-overlay/60"
      >
        <Avatar
          src={item.actor?.avatarUrl ?? null}
          name={actor}
          alt=""
          size="xs"
          className="h-7 w-7 shrink-0 border-0 bg-overlay/15 text-2xs text-ink-strong"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-ink-strong text-sm">
            {readableAction(item.action)}
          </span>
          <span className="mt-0.5 block truncate text-ink-muted text-xs">
            {actor}
            {" · "}
            <time
              dateTime={item.createdAt}
              title={formatDateTime(item.createdAt)}
            >
              {relativeTime(item.createdAt)}
            </time>
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "h-4 w-4 shrink-0 text-ink-subtle transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <dl
          id={detailsId}
          className="flex flex-col gap-1.5 px-4 pb-3 text-xs"
          data-testid={`audit-details-${item.id}`}
        >
          <Detail label={t("auditLog.column.action")}>
            <code>{item.action}</code>
          </Detail>
          {target && (
            <Detail label={t("auditLog.column.target")}>{target}</Detail>
          )}
          <Detail label={t("auditLog.column.time")}>
            {formatDateTime(item.createdAt)}
          </Detail>
          {item.ip && <Detail label={t("auditLog.ip")}>{item.ip}</Detail>}
        </dl>
      )}
    </div>
  );
}

function DebouncedInput({
  label,
  value,
  placeholder,
  onCommit,
  testId,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onCommit: (value: string) => void;
  testId: string;
}) {
  const [text, setText] = useState(value);
  useEffect(() => {
    setText(value);
  }, [value]);
  useDebounceEffect(
    () => {
      if (text !== value) {
        onCommit(text);
      }
    },
    [text],
    { wait: 450 },
  );
  return (
    <InputField
      value={text}
      aria-label={label}
      placeholder={placeholder ?? label}
      maxLength={200}
      onChange={(event) => setText(event.target.value)}
      data-testid={testId}
    />
  );
}

function AuditFiltersBar() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const { filters } = useAppSelector(selectAuditLog);
  const members = useAppSelector(selectMembers);
  const projects = useAppSelector(selectProjects);
  const [showMore, setShowMore] = useState(() =>
    ADVANCED.some((key) => filters[key] !== INITIAL_AUDIT_FILTERS[key]),
  );

  useEffect(() => {
    dispatch(fetchMembers());
  }, [dispatch]);

  const apply = (next: Partial<AuditFilters>) => {
    dispatch(setAuditFilters(next));
    dispatch(fetchAuditLog());
  };

  return (
    <div className="flex flex-col gap-3" data-testid="audit-filters">
      <ListToolbar>
        <ListToolbar.Search
          value={filters.q}
          placeholder={t("auditLog.filter.search")}
          onSearch={(q) => apply({ q })}
          data-testid="audit-search"
        />
        <ListToolbar.Filters>
          <ListToolbar.Filter
            label={t("auditLog.filter.actor")}
            value={filters.actorUserId}
            options={[
              { value: "", title: t("auditLog.filter.anyone") },
              ...members.map((member) => ({
                value: member.userId,
                title: member.name || member.email || member.userId,
              })),
            ]}
            onChange={(actorUserId) => apply({ actorUserId })}
            data-testid="audit-actor-filter"
          />
          <ListToolbar.Filter
            label={t("auditLog.filter.project")}
            value={filters.projectId}
            options={[
              { value: "", title: t("auditLog.filter.allProjects") },
              ...projects.map((project) => ({
                value: project.id,
                title: project.name,
              })),
            ]}
            onChange={(projectId) => apply({ projectId })}
            data-testid="audit-project-filter"
          />
        </ListToolbar.Filters>
      </ListToolbar>

      {showMore && (
        <div
          className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-3"
          data-testid="audit-more-filters"
        >
          <DebouncedInput
            label={t("auditLog.filter.actionPrefix")}
            value={filters.actionPrefix}
            onCommit={(actionPrefix) => apply({ actionPrefix })}
            testId="audit-action-prefix"
          />
          <DebouncedInput
            label={t("auditLog.filter.targetType")}
            value={filters.targetType}
            onCommit={(targetType) => apply({ targetType })}
            testId="audit-target-type"
          />
          <DebouncedInput
            label={t("auditLog.filter.targetId")}
            value={filters.targetId}
            onCommit={(targetId) => apply({ targetId })}
            testId="audit-target-id"
          />
          <TextInput
            type="date"
            aria-label={t("auditLog.filter.from")}
            value={filters.from}
            onChange={(from) => apply({ from })}
          />
          <TextInput
            type="date"
            aria-label={t("auditLog.filter.to")}
            value={filters.to}
            onChange={(to) => apply({ to })}
          />
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          intent="ghost"
          size="sm"
          className="btn-no-lift"
          icon={<SlidersHorizontal aria-hidden="true" className="h-4 w-4" />}
          aria-expanded={showMore}
          onClick={() => setShowMore((value) => !value)}
          data-testid="audit-more-toggle"
        >
          {showMore ? t("auditLog.filter.fewer") : t("auditLog.filter.more")}
        </Button>
        {isFiltered(filters) && (
          <Button
            type="button"
            intent="ghost"
            size="sm"
            className="btn-no-lift"
            onClick={() => apply(INITIAL_AUDIT_FILTERS)}
            data-testid="audit-clear-filters"
          >
            {t("auditLog.filter.clear")}
          </Button>
        )}
      </div>
    </div>
  );
}

function AuditLog() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const audit = useAppSelector(selectAuditLog);
  const canExport = useAppSelector(selectCan(PERMISSION.REPORTS_EXPORT));

  useEffect(() => {
    dispatch(fetchAuditLog());
  }, [dispatch]);

  return (
    <SectionCard
      title={t("auditLog.title")}
      description={t("auditLog.description")}
      action={
        canExport && (
          <ExportCsvButton
            onExport={() => exportAuditLog(auditParams(audit.filters))}
            data-testid="audit-export"
          />
        )
      }
      data-testid="audit-log"
    >
      <AuditFiltersBar />

      {audit.status === "idle" || audit.status === "loading" ? (
        <PageSpinner />
      ) : audit.status === "failed" ? (
        <div data-testid="audit-error">
          <RetryState
            message={audit.error ?? t("auditLog.error.title")}
            onRetry={() => dispatch(fetchAuditLog())}
          />
        </div>
      ) : audit.items.length === 0 ? (
        <EmptyState
          variant="plain"
          size="sm"
          icon={<ScrollText className="h-5 w-5" />}
          title={t("auditLog.empty.title")}
          description={
            isFiltered(audit.filters)
              ? t("auditLog.empty.filtered")
              : t("auditLog.empty.description")
          }
          data-testid="audit-empty"
        />
      ) : (
        <ListCard data-testid="audit-table">
          {audit.items.map((item) => (
            <AuditEvent key={item.id} item={item} />
          ))}
        </ListCard>
      )}

      {audit.status === "loaded" && audit.nextCursor && (
        <div className="flex justify-center">
          <Button
            type="button"
            intent="ghost"
            size="sm"
            className="btn-no-lift"
            loading={audit.isLoadingMore}
            onClick={() => dispatch(fetchAuditLog({ append: true }))}
            data-testid="audit-load-more"
          >
            {t("auditLog.loadMore")}
          </Button>
        </div>
      )}
    </SectionCard>
  );
}

export function AuditLogSettings() {
  const { t } = useTranslation();
  const canRead = useAppSelector(selectCan(PERMISSION.AUDIT_READ));

  return (
    <SettingsPage
      titleKey="page.settings.auditLog.title"
      descriptionKey="page.settings.auditLog.description"
    >
      {canRead ? (
        <AuditLog />
      ) : (
        <EmptyState
          icon={<Lock className="h-5 w-5" />}
          title={t("auditLog.noAccess.title")}
          description={t("auditLog.noAccess.description")}
          data-testid="audit-no-access"
        />
      )}
    </SettingsPage>
  );
}
