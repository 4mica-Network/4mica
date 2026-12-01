import { Card, cn, Tag } from "@4mica/ui";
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

export function PolicyCard({ policy }: { policy: SpendingPolicy }) {
  const subtitle = usePolicySubtitle(policy);

  return (
    <Link
      to={`/finance/policies/${policy.id}`}
      className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-overlay/40"
      data-testid={`policy-link-${policy.id}`}
    >
      <Card
        className={cn(
          "flex items-center gap-4 transition-colors group-hover:border-overlay/20",
          policy.frozen && "border-danger/40",
        )}
        data-testid={`policy-${policy.id}`}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate font-semibold text-ink-strong text-sm">
              {policy.name}
            </h3>
            <PolicyTags policy={policy} />
          </div>
          <p className="mt-1 text-ink-muted text-xs">{subtitle}</p>
        </div>
        <ChevronRight
          aria-hidden="true"
          className="h-4 w-4 shrink-0 text-ink-subtle transition-colors group-hover:text-ink-body"
        />
      </Card>
    </Link>
  );
}
