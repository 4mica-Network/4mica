import { Button, Modal } from "@4mica/ui";
import { SCIM_BASE_URL } from "@api/security";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import {
  runSecurityOp,
  securityPendingKeys,
  selectIsSecurityPending,
} from "@stores/security";
import type { RevealedSecuritySecret } from "@stores/security/type";
import { type FormEvent, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { FieldRow, TextInput } from "@/components/form";

export function CreateScimTokenModal({
  isOpen,
  onClose,
  onReveal,
}: {
  isOpen: boolean;
  onClose: () => void;
  onReveal: (secret: RevealedSecuritySecret) => void;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const formId = useId();
  const isCreating = useAppSelector(
    selectIsSecurityPending(securityPendingKeys.op("createScimToken")),
  );
  const [name, setName] = useState("");

  useEffect(() => {
    if (isOpen) {
      setName("");
    }
  }, [isOpen]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || isCreating) {
      return;
    }
    dispatch(
      runSecurityOp({ op: "createScimToken", name: name.trim() }, onReveal),
    );
    onClose();
  };

  return (
    <Modal
      closeLabel={t("modal.close")}
      isOpen={isOpen}
      onClose={onClose}
      title={t("security.scim.newToken")}
      description={t("security.scim.baseUrlHint", { url: SCIM_BASE_URL })}
      size="md"
      data-testid="scim-token-modal"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button intent="ghost" size="sm" onClick={onClose}>
            {t("confirm.cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            intent="invert"
            size="sm"
            className="btn-no-lift min-w-24 text-sm"
            loading={isCreating}
            disabled={!name.trim()}
            data-testid="scim-token-create"
          >
            {t("security.scim.createToken")}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} noValidate>
        <FieldRow
          title={t("security.scim.tokenName")}
          htmlFor="scim-token-name"
          required
        >
          <TextInput
            id="scim-token-name"
            value={name}
            autoFocus
            placeholder={t("security.scim.tokenPlaceholder")}
            maxLength={120}
            onChange={setName}
          />
        </FieldRow>
      </form>
    </Modal>
  );
}
