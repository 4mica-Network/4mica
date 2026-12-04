import { Button, Modal } from "@4mica/ui";
import {
  createApiKey,
  selectDeveloperError,
  selectDeveloperIssues,
  selectIsDeveloperPending,
} from "@stores/developer";
import {
  API_KEY_SCOPES,
  type ApiKeyScope,
  type RevealSecret,
} from "@stores/developer/type";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { invalidAllowlistEntries, parseAllowlist } from "@utils/ipAllowlist";
import { type FormEvent, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScopePicker } from "@/components/ApiKey";
import { FieldRow, TextInput } from "@/components/form";
import { IpAllowlistField } from "@/components/IpAllowlistField";
import { useOnSuccess } from "@/hooks/useOnSuccess";

const endOfDay = (date: string) =>
  new Date(`${date}T23:59:59.999`).toISOString();

export function CreateApiKeyModal({
  isOpen,
  onClose,
  onReveal,
}: {
  isOpen: boolean;
  onClose: () => void;
  onReveal: RevealSecret;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const formId = useId();
  const issues = useAppSelector(selectDeveloperIssues);
  const error = useAppSelector(selectDeveloperError);
  const isCreating = useAppSelector(selectIsDeveloperPending("createApiKey"));
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ApiKeyScope[]>([...API_KEY_SCOPES]);
  const [expiresOn, setExpiresOn] = useState("");
  const [ipAllowlist, setIpAllowlist] = useState("");
  const allowlist = parseAllowlist(ipAllowlist);
  const allowlistValid = invalidAllowlistEntries(allowlist).length === 0;
  const canSubmit = Boolean(name.trim()) && scopes.length > 0 && allowlistValid;

  useEffect(() => {
    if (isOpen) {
      setName("");
      setScopes([...API_KEY_SCOPES]);
      setExpiresOn("");
      setIpAllowlist("");
    }
  }, [isOpen]);

  useOnSuccess(isCreating, error !== null, onClose);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || isCreating) {
      return;
    }
    dispatch(
      createApiKey(
        {
          name: name.trim(),
          scopes,
          ...(expiresOn ? { expiresAt: endOfDay(expiresOn) } : {}),
          ...(allowlist.length > 0 ? { ipAllowlist: allowlist } : {}),
        },
        onReveal,
      ),
    );
  };

  return (
    <Modal
      closeLabel={t("modal.close")}
      isOpen={isOpen}
      onClose={onClose}
      title={t("developer.keys.createTitle")}
      description={t("developer.keys.description")}
      size="md"
      data-testid="create-api-key-modal"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button
            intent="ghost"
            size="sm"
            onClick={onClose}
            disabled={isCreating}
          >
            {t("confirm.cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            intent="invert"
            size="sm"
            className="btn-no-lift min-w-24 text-sm"
            loading={isCreating}
            disabled={!canSubmit}
            data-testid="create-api-key-submit"
          >
            {t("developer.keys.create")}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} noValidate>
        <FieldRow
          title={t("developer.keys.nameLabel")}
          htmlFor="api-key-name"
          required
        >
          <TextInput
            id="api-key-name"
            value={name}
            autoFocus
            placeholder={t("developer.keys.namePlaceholder")}
            error={issues.name}
            maxLength={120}
            onChange={setName}
          />
        </FieldRow>
        <ScopePicker
          idPrefix="api-key-scope"
          value={scopes}
          onChange={setScopes}
          error={
            scopes.length === 0 ? t("apiKey.scopesRequired") : issues.scopes
          }
        />
        <FieldRow
          title={t("developer.keys.expiry")}
          description={t("developer.keys.expiryHint")}
          htmlFor="api-key-expiry"
        >
          <TextInput
            id="api-key-expiry"
            type="date"
            value={expiresOn}
            error={issues.expiresAt}
            onChange={setExpiresOn}
          />
        </FieldRow>
        <IpAllowlistField
          id="api-key-ip"
          value={ipAllowlist}
          onChange={setIpAllowlist}
        />
      </form>
    </Modal>
  );
}
