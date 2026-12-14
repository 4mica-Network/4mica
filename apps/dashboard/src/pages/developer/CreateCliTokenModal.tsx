import { Button, Modal, Segmented } from "@4mica/ui";
import {
  createCliToken,
  selectDeveloperError,
  selectIsDeveloperPending,
} from "@stores/developer";
import type {
  CliScope,
  NewCliToken,
  RevealSecret,
} from "@stores/developer/type";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { type FormEvent, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ComboBox,
  FieldRow,
  InlineFieldRow,
  TextInput,
} from "@/components/form";
import { useOnSuccess } from "@/hooks/useOnSuccess";

const CHOOSABLE: { scope: CliScope; key: string }[] = [
  { scope: "wallets:read", key: "developer.cli.authorize.scope.walletsRead" },
  { scope: "wallets:link", key: "developer.cli.authorize.scope.walletsLink" },
  {
    scope: "wallets:unlink",
    key: "developer.cli.authorize.scope.walletsUnlink",
  },
];

const DEFAULT_SCOPES: CliScope[] = ["wallets:read"];

export function CreateCliTokenModal({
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
  const error = useAppSelector(selectDeveloperError);
  const isCreating = useAppSelector(selectIsDeveloperPending("createCliToken"));
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<CliScope[]>(DEFAULT_SCOPES);
  const [lifetime, setLifetime] = useState<NewCliToken["expiresInDays"]>(90);

  useEffect(() => {
    if (isOpen) {
      setName("");
      setScopes(DEFAULT_SCOPES);
      setLifetime(90);
    }
  }, [isOpen]);

  useOnSuccess(isCreating, error !== null, onClose);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || isCreating) {
      return;
    }
    dispatch(
      createCliToken(
        {
          name: trimmed,
          scopes: ["account:read", ...scopes],
          expiresInDays: lifetime,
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
      title={t("developer.cli.createTitle")}
      description={t("developer.cli.createDescription")}
      size="md"
      data-testid="create-cli-token-modal"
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
            disabled={!name.trim()}
            data-testid="create-cli-token-submit"
          >
            {t("developer.cli.create")}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} noValidate>
        <FieldRow
          title={t("developer.cli.nameLabel")}
          htmlFor="cli-token-name"
          required
        >
          <TextInput
            id="cli-token-name"
            value={name}
            autoFocus
            placeholder={t("developer.cli.namePlaceholder")}
            maxLength={120}
            onChange={setName}
          />
        </FieldRow>
        <FieldRow title={t("developer.cli.permissions")} htmlFor="cli-scopes">
          <ComboBox
            id="cli-scopes"
            searchable={false}
            options={CHOOSABLE.map(({ scope, key }) => ({
              value: scope,
              title: t(key),
            }))}
            selectedValues={scopes}
            selectedText={() =>
              CHOOSABLE.filter(({ scope }) => scopes.includes(scope))
                .map(({ key }) => t(key))
                .join(", ")
            }
            onChange={(selected) =>
              setScopes(
                CHOOSABLE.map(({ scope }) => scope).filter((scope) =>
                  selected.includes(scope),
                ),
              )
            }
            data-testid="cli-scopes"
          />
        </FieldRow>
        <InlineFieldRow title={t("developer.cli.lifetime")}>
          <Segmented
            label={t("developer.cli.lifetime")}
            value={lifetime}
            options={[
              { value: 30, label: t("developer.cli.lifetime30") },
              { value: 90, label: t("developer.cli.lifetime90") },
              { value: 365, label: t("developer.cli.lifetime365") },
            ]}
            onChange={setLifetime}
          />
        </InlineFieldRow>
      </form>
    </Modal>
  );
}
