import { Button, Pagination } from "@4mica/ui";
import {
  fetchPolicies,
  selectPolicies,
  selectPoliciesError,
  selectPoliciesLimit,
  selectPoliciesPage,
  selectPoliciesStatus,
  selectPoliciesTotal,
  setPolicyPage,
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
import { PolicyFormModal } from "./PolicyFormModal";
import { PolicyRow } from "./PolicyRow";

export function SpendingPolicies() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const policies = useAppSelector(selectPolicies);
  const status = useAppSelector(selectPoliciesStatus);
  const error = useAppSelector(selectPoliciesError);
  const total = useAppSelector(selectPoliciesTotal);
  const page = useAppSelector(selectPoliciesPage);
  const limit = useAppSelector(selectPoliciesLimit);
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
        <div className="flex flex-col gap-4">
          <div
            className="divide-y divide-overlay/10 overflow-hidden rounded-lg border border-overlay/10"
            data-testid="policies-list"
          >
            {policies.map((policy) => (
              <PolicyRow key={policy.id} policy={policy} />
            ))}
          </div>

          <div className="flex justify-end">
            <Pagination
              page={page}
              perPage={limit}
              total={total}
              onPrev={() => dispatch(setPolicyPage(page - 1))}
              onNext={() => dispatch(setPolicyPage(page + 1))}
              labels={{
                previous: t("finance.pagination.previous"),
                next: t("finance.pagination.next"),
              }}
              data-testid="policies"
            />
          </div>
        </div>
      </ListState>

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
