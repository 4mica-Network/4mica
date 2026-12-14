import { Button } from "@4mica/ui";
import {
  deletePolicy,
  financePendingKeys,
  selectFinanceError,
  selectIsFinancePending,
} from "@stores/finance";
import type { SpendingPolicy } from "@stores/finance/type";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SectionCard } from "@/components/layout";
import { useOnSuccess } from "@/hooks/useOnSuccess";

export function PolicyControls({ policy }: { policy: SpendingPolicy }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isPending = useAppSelector(
    selectIsFinancePending(financePendingKeys.policy(policy.id)),
  );
  const failed = Boolean(useAppSelector(selectFinanceError));
  const [confirming, setConfirming] = useState(false);
  const close = () => setConfirming(false);

  useOnSuccess(isPending, failed, close);

  return (
    <>
      <SectionCard
        title={t("finance.policy.detail.deleteTitle")}
        description={t("finance.policy.detail.deleteLead")}
        data-testid="policy-delete-panel"
        action={
          <Button
            type="button"
            intent="ghost"
            size="sm"
            className="btn-no-lift border border-danger/40 text-danger hover:border-danger hover:bg-danger hover:text-white"
            icon={<Trash2 aria-hidden="true" className="h-4 w-4" />}
            disabled={isPending}
            onClick={() => setConfirming(true)}
            data-testid="policy-delete"
          >
            {t("confirm.delete")}
          </Button>
        }
      />

      <ConfirmDialog
        isOpen={confirming}
        title={t("finance.policy.deleteTitle", { name: policy.name })}
        confirmLabel={t("confirm.delete")}
        isPending={isPending}
        onConfirm={() => dispatch(deletePolicy({ id: policy.id }))}
        onClose={close}
        data-testid="policy-delete-dialog"
      >
        <p>{t("finance.policy.deleteBody")}</p>
      </ConfirmDialog>
    </>
  );
}
