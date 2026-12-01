import { cn, Tag } from "@4mica/ui";
import type { SpendingPolicy } from "@stores/finance/type";
import { useAppSelector } from "@stores/hooks";
import { selectProjects } from "@stores/project/selector";
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { tokenLabel } from "@/components/Finance/token";
import { useWorkspaceMode } from "@/hooks/useWorkspaceMode";
import { scopeLabelKey } from "./usePolicyFields";

function useTargetLabel(policy: SpendingPolicy): string {
  const { t } = useTranslation();
  const projects = useAppSelector(selectProjects);
  const { personal } = useWorkspaceMode();
  if (policy.scope === "ORGANIZATION") {
    return t(scopeLabelKey("ORGANIZATION", personal));
  }
  if (policy.scope === "PROJECT") {
    const project = projects.find((item) => item.id === policy.projectId);
    return `${t("finance.scope.PROJECT")} · ${project?.name ?? policy.projectId ?? ""}`;
  }
  const id = policy.scope === "AGENT" ? policy.agentId : policy.apiKeyId;
  return `${t(`finance.scope.${policy.scope}`)} · ${id?.slice(0, 8) ?? ""}`;
}

function PolicyTags({ policy }: { policy: SpendingPolicy }) {
  const { t } = useTranslation();
  return (
    <>
      <Tag
        size="sm"
        variant={policy.mode === "ENFORCE" ? "default" : "neutral"}
        data-testid={`policy-mode-${policy.id}`}
      >
        {t(`finance.mode.${policy.mode}`)}
      </Tag>
      {policy.frozen && (
        <Tag
          size="sm"
          variant="error"
          data-testid={`policy-frozen-${policy.id}`}
        >
          {t("finance.policy.frozen")}
        </Tag>
      )}
      {!policy.enabled && (
        <Tag size="sm" variant="neutral">
          {t("finance.policy.disabled")}
        </Tag>
      )}
    </>
  );
}

function usePolicySubtitle(policy: SpendingPolicy): string {
  const { t } = useTranslation();
  const target = useTargetLabel(policy);
  const token = policy.network
    ? tokenLabel(policy.network, policy.assetAddress)
    : t("finance.policy.anyToken");
  return `${target} · ${token}`;
}

export function PolicyRow({ policy }: { policy: SpendingPolicy }) {
  const subtitle = usePolicySubtitle(policy);

  return (
    <div
      className={cn(
        "group relative flex w-full items-center gap-3 bg-surface px-4 py-3.5 transition-colors hover:bg-overlay/5",
        policy.frozen && "bg-danger/5",
      )}
      data-testid={`policy-${policy.id}`}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Link
            className="min-w-0 truncate font-semibold text-base text-ink-strong outline-none after:absolute after:inset-0 focus-visible:underline focus-visible:after:rounded-sm focus-visible:after:ring-2 focus-visible:after:ring-overlay/60 focus-visible:after:ring-inset"
            to={`/finance/policies/${policy.id}`}
            data-testid={`policy-link-${policy.id}`}
          >
            {policy.name}
          </Link>
          <PolicyTags policy={policy} />
        </div>
        <p className="min-w-0 truncate text-ink-muted text-sm">{subtitle}</p>
      </div>
      <ChevronRight
        aria-hidden="true"
        className="h-4 w-4 shrink-0 text-ink-subtle transition-colors group-hover:text-ink-body"
      />
    </div>
  );
}
