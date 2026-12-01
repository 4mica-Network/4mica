import { Button } from "@4mica/ui";
import {
  fetchPolicies,
  selectPolicies,
  selectPoliciesError,
  selectPoliciesStatus,
} from "@stores/finance";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { selectCan } from "@stores/organization/selector";
import { PERMISSION } from "@stores/organization/type";
import { Plus, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FinancePage } from "@/components/Finance/FinancePage";
import { ListState } from "@/components/Finance/ListState";
import { useWorkspaceMode } from "@/hooks/useWorkspaceMode";
import { BudgetAlerts } from "./BudgetAlerts";
import { PolicyCard } from "./PolicyCard";
import { PolicyFormModal } from "./PolicyFormModal";

export function SpendingPolicies() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const policies = useAppSelector(selectPolicies);
  const status = useAppSelector(selectPoliciesStatus);
  const error = useAppSelector(selectPoliciesError);
  const canManage = useAppSelector(selectCan(PERMISSION.FINANCE_MANAGE));
  const { personal } = useWorkspaceMode();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    dispatch(fetchPolicies());
  }, [dispatch]);

  return (
    <FinancePage
      titleKey={personal ? "finance.limits.title" : "finance.policies.title"}
      descriptionKey={
        personal ? "finance.limits.description" : "finance.policies.description"
      }
      action={
        canManage && (
          <Button
            type="button"
            intent="invert"
            size="sm"
            className="btn-no-lift"
            icon={<Plus aria-hidden="true" className="h-4 w-4" />}
            onClick={() => setOpen(true)}
            data-testid="policy-create"
          >
            {personal
              ? t("finance.limits.create")
              : t("finance.policies.create")}
          </Button>
        )
      }
    >
      <ListState
        status={status}
        error={error}
        isEmpty={policies.length === 0}
        empty={{
          icon: <ShieldCheck className="h-5 w-5" />,
          title: t("finance.policies.emptyTitle"),
          description: t("finance.policies.emptyDescription"),
        }}
        onRetry={() => dispatch(fetchPolicies())}
        data-testid="policies"
      >
        <div className="flex flex-col gap-3" data-testid="policies-list">
          {policies.map((policy) => (
            <PolicyCard key={policy.id} policy={policy} canManage={canManage} />
          ))}
        </div>
      </ListState>

      {personal && <BudgetAlerts canManage={canManage} />}

      {canManage && (
        <PolicyFormModal
          isOpen={open}
          simple={personal}
          onClose={() => setOpen(false)}
        />
      )}
    </FinancePage>
  );
}
