import { EmptyState, Tag } from "@4mica/ui";
import { downloadComplianceCsv, downloadComplianceJson } from "@api/security";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import {
  allows,
  selectActiveOrganization,
  selectCan,
} from "@stores/organization/selector";
import { PERMISSION } from "@stores/organization/type";
import {
  fetchComplianceReport,
  selectComplianceReport,
  selectComplianceReportError,
  selectComplianceReportStatus,
} from "@stores/security";
import type {
  CheckStatus,
  ComplianceApiKey,
  ComplianceReport,
} from "@stores/security/type";
import { formatDate } from "@utils/format";
import { ArrowRight, KeyRound, TriangleAlert } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { ExportCsvButton } from "@/components/ExportCsv";
import { ListCard, ListItem } from "@/components/ListCard";
import { SectionCard } from "@/components/layout";
import { PageSpinner } from "@/components/PageSpinner";
import { Unavailable } from "@/components/SecurityNotice";
import { SettingsPage } from "@/components/SettingsPage";
import { useWorkspaceMode } from "@/hooks/useWorkspaceMode";
import { NAV_SECTIONS, navItems, resolveNav, SETTINGS_SECTIONS } from "@/nav";

const CHECK_VARIANT: Record<CheckStatus, "success" | "warning" | "error"> = {
  pass: "success",
  warn: "warning",
  fail: "error",
};

const CHECK_ORDER: Record<CheckStatus, number> = { fail: 0, warn: 1, pass: 2 };

export const CHECK_DESTINATIONS: Record<string, string> = {
  mfa_required: "/settings/security",
  mfa_coverage: "/settings/team",
  sso_enforced: "/settings/sso",
  owner_redundancy: "/settings/team",
  ip_allowlist: "/settings/security",
  session_max_age: "/settings/security",
  api_key_rotation: "/settings/developer",
  api_key_usage: "/settings/developer",
  api_key_ip_restriction: "/settings/developer",
  spending_policies: "/finance/policies",
  audit_streaming: "/settings/audit-streams",
  audit_retention: "/settings/governance",
};

function useDestinations() {
  const mode = useWorkspaceMode();
  const organization = useAppSelector(selectActiveOrganization);
  const items = navItems(
    resolveNav([...NAV_SECTIONS, ...SETTINGS_SECTIONS], mode, (permission) =>
      allows(organization, permission),
    ),
  );
  return (path: string | undefined) =>
    path ? items.find((item) => item.to === path) : undefined;
}

function GoTo({
  to,
  label,
  testId,
}: {
  to: string;
  label: string;
  testId: string;
}) {
  return (
    <Link
      to={to}
      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-ink-muted text-xs transition-colors hover:bg-overlay/5 hover:text-ink-strong"
      data-testid={testId}
    >
      {label}
      <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
    </Link>
  );
}

export const countChecks = (report: ComplianceReport) => ({
  pass: report.checks.filter((check) => check.status === "pass").length,
  warn: report.checks.filter((check) => check.status === "warn").length,
  fail: report.checks.filter((check) => check.status === "fail").length,
});

export const sortChecks = (checks: ComplianceReport["checks"]) =>
  [...checks].sort((a, b) => CHECK_ORDER[a.status] - CHECK_ORDER[b.status]);

function ChecksCard({ report }: { report: ComplianceReport }) {
  const { t } = useTranslation();
  const counts = countChecks(report);
  const attention = counts.warn + counts.fail;
  const destination = useDestinations();

  return (
    <SectionCard
      title={t("security.report.checks")}
      description={t("security.report.generated", {
        date: formatDate(report.generatedAt),
      })}
      data-testid="report-checks"
      action={
        <Tag
          size="sm"
          variant={
            counts.fail > 0 ? "error" : attention > 0 ? "warning" : "success"
          }
          data-testid="report-summary"
        >
          {attention > 0
            ? t("security.report.attention", { count: attention })
            : t("security.report.allPass")}
        </Tag>
      }
    >
      <ListCard>
        {sortChecks(report.checks).map((check) => {
          const target = destination(CHECK_DESTINATIONS[check.id]);
          return (
            <ListItem
              key={check.id}
              data-testid={`check-${check.id}`}
              title={check.title}
              hint={check.detail}
              actions={
                <>
                  {target && (
                    <GoTo
                      to={target.to}
                      label={t(target.labelKey)}
                      testId={`check-link-${check.id}`}
                    />
                  )}
                  <Tag size="sm" variant={CHECK_VARIANT[check.status]}>
                    {t(`security.report.status.${check.status}`)}
                  </Tag>
                </>
              }
            />
          );
        })}
      </ListCard>
    </SectionCard>
  );
}

function ApiKeysCard({ keys }: { keys: ComplianceApiKey[] }) {
  const { t } = useTranslation();
  const developer = useDestinations()("/settings/developer");

  return (
    <SectionCard
      title={t("security.report.keys.title")}
      description={t("security.report.keys.description")}
      data-testid="report-credentials"
      action={
        developer && (
          <GoTo
            to={developer.to}
            label={t("security.report.keys.manage")}
            testId="report-keys-link"
          />
        )
      }
    >
      {keys.length === 0 ? (
        <EmptyState
          variant="plain"
          size="sm"
          icon={<KeyRound className="h-5 w-5" />}
          title={t("security.report.keys.emptyTitle")}
          description={t("security.report.keys.emptyDescription")}
          data-testid="report-api-keys-empty"
        />
      ) : (
        <ListCard data-testid="report-api-keys">
          {keys.map((key) => (
            <ListItem
              key={key.id}
              data-testid={`report-key-${key.id}`}
              title={key.name}
              tag={
                <Tag size="sm" variant="neutral">
                  {key.environment === "PRODUCTION"
                    ? t("environment.production")
                    : t("environment.sandbox")}
                </Tag>
              }
              hint={[
                t("security.report.key.age", { count: key.ageDays }),
                key.lastUsedAt
                  ? t("security.report.key.lastUsed", {
                      date: formatDate(key.lastUsedAt),
                    })
                  : t("security.report.key.neverUsed"),
              ].join(" · ")}
              actions={
                <Tag
                  size="sm"
                  variant={key.ipRestricted ? "success" : "warning"}
                >
                  {key.ipRestricted
                    ? t("security.report.key.restricted")
                    : t("security.report.key.open")}
                </Tag>
              }
            />
          ))}
        </ListCard>
      )}
    </SectionCard>
  );
}

function ExportCard() {
  const { t } = useTranslation();
  return (
    <SectionCard
      title={t("security.report.export.title")}
      description={t("security.report.export.description")}
      data-testid="report-export"
      action={
        <div className="flex items-center gap-2">
          <ExportCsvButton
            label={t("security.report.downloadJson")}
            onExport={downloadComplianceJson}
            data-testid="report-download-json"
          />
          <ExportCsvButton
            label={t("security.report.downloadCsv")}
            onExport={downloadComplianceCsv}
            data-testid="report-download-csv"
          />
        </div>
      }
    />
  );
}

function ReportContent() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const report = useAppSelector(selectComplianceReport);
  const status = useAppSelector(selectComplianceReportStatus);
  const error = useAppSelector(selectComplianceReportError);

  useEffect(() => {
    dispatch(fetchComplianceReport());
  }, [dispatch]);

  if (status === "failed" && !report) {
    return (
      <EmptyState
        icon={<TriangleAlert className="h-5 w-5" />}
        title={t("security.report.loadFailed")}
        description={error ?? undefined}
        action={{
          label: t("security.retry"),
          onClick: () => dispatch(fetchComplianceReport()),
        }}
        data-testid="report-error"
      />
    );
  }
  if (!report) {
    return <PageSpinner />;
  }
  return (
    <>
      <ChecksCard report={report} />
      <ApiKeysCard keys={report.credentials.apiKeys} />
      <ExportCard />
    </>
  );
}

export function SecurityCheckupSettings() {
  const organization = useAppSelector(selectActiveOrganization);
  const canRead = useAppSelector(selectCan(PERMISSION.COMPLIANCE_READ));

  return (
    <SettingsPage
      titleKey="page.settings.securityCheckup.title"
      descriptionKey="page.settings.securityCheckup.description"
    >
      {!canRead || organization?.personal ? <Unavailable /> : <ReportContent />}
    </SettingsPage>
  );
}
