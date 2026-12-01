import { Button } from "@4mica/ui";
import {
  deletePolicy,
  financePendingKeys,
  freezePolicy,
  selectFinanceError,
  selectIsFinancePending,
} from "@stores/finance";
import type { SpendingPolicy } from "@stores/finance/type";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { Snowflake, Sun, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SectionCard } from "@/components/layout";
import { useOnSuccess } from "@/hooks/useOnSuccess";

type Confirming = "freeze" | "delete" | null;

export function PolicyControls({ policy }: { policy: SpendingPolicy }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isPending = useAppSelector(
    selectIsFinancePending(financePendingKeys.policy(policy.id)),
  );
  const failed = Boolean(useAppSelector(selectFinanceError));
  const [confirming, setConfirming] = useState<Confirming>(null);
  const close = () => setConfirming(null);

  useOnSuccess(isPending, failed, close);

  const frozen = policy.frozen;
  const FreezeIcon = frozen ? Sun : Snowflake;

  return (
    <>
      <SectionCard
        title={t(
          frozen
            ? "finance.policy.detail.unfreezeTitle"
            : "finance.policy.detail.freezeTitle",
        )}
        description={t(
          frozen
            ? "finance.policy.detail.unfreezeLead"
            : "finance.policy.detail.freezeLead",
        )}
        data-testid="policy-freeze-panel"
        action={
          <Button
            type="button"
            intent="ghost"
            size="sm"
            className="btn-no-lift border border-overlay/10"
            icon={<FreezeIcon aria-hidden="true" className="h-4 w-4" />}
            disabled={isPending}
            onClick={() => setConfirming("freeze")}
            data-testid="policy-freeze"
          >
            {t(frozen ? "finance.policy.unfreeze" : "finance.policy.freeze")}
          </Button>
        }
      />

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
            onClick={() => setConfirming("delete")}
            data-testid="policy-delete"
          >
            {t("confirm.delete")}
          </Button>
        }
      />

      <ConfirmDialog
        isOpen={confirming === "freeze"}
        title={t(
          frozen
            ? "finance.policy.unfreezeTitle"
            : "finance.policy.freezeTitle",
          { name: policy.name },
        )}
        confirmLabel={t(
          frozen ? "finance.policy.unfreeze" : "finance.policy.freeze",
        )}
        intent={frozen ? "invert" : "danger"}
        isPending={isPending}
        onConfirm={() =>
          dispatch(freezePolicy({ id: policy.id, frozen: !frozen }))
        }
        onClose={close}
        data-testid="policy-freeze-dialog"
      >
        <p>
          {t(
            frozen
              ? "finance.policy.unfreezeBody"
              : "finance.policy.freezeBody",
          )}
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={confirming === "delete"}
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
