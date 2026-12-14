import { Button, Modal } from "@4mica/ui";
import {
  createWebhook,
  selectDeveloperError,
  selectDeveloperIssues,
  selectIsDeveloperPending,
  selectWebhookEvents,
} from "@stores/developer";
import type { RevealSecret } from "@stores/developer/type";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { type FormEvent, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ComboBox, FieldRow, TextInput } from "@/components/form";
import { useOnSuccess } from "@/hooks/useOnSuccess";

export function CreateWebhookModal({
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
  const events = useAppSelector(selectWebhookEvents);
  const issues = useAppSelector(selectDeveloperIssues);
  const error = useAppSelector(selectDeveloperError);
  const isCreating = useAppSelector(selectIsDeveloperPending("createWebhook"));
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [selected, setSelected] = useState<Array<string | number>>([]);

  const options = useMemo(
    () => events.map((e) => ({ title: e.slug, value: e.slug })),
    [events],
  );

  useEffect(() => {
    if (isOpen) {
      setUrl("");
      setDescription("");
      setSelected([]);
    }
  }, [isOpen]);

  useOnSuccess(isCreating, error !== null, onClose);

  const trimmedUrl = url.trim();
  const urlError =
    trimmedUrl === ""
      ? undefined
      : !trimmedUrl.startsWith("https://")
        ? t("validation.httpsUrl")
        : trimmedUrl.length > 2048
          ? t("validation.tooLong", { max: 2048 })
          : undefined;
  const canSubmit =
    trimmedUrl.length > 0 && urlError === undefined && selected.length > 0;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || isCreating) {
      return;
    }
    dispatch(
      createWebhook(
        {
          url: trimmedUrl,
          description: description.trim() || null,
          events: selected.map(String),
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
      title={t("developer.webhooks.createTitle")}
      description={t("developer.webhooks.description")}
      size="md"
      data-testid="create-webhook-modal"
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
            data-testid="create-webhook-submit"
          >
            {t("developer.webhooks.create")}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} noValidate>
        <FieldRow
          title={t("developer.webhooks.url")}
          description={t("developer.webhooks.urlHint")}
          htmlFor="webhook-url"
          required
        >
          <TextInput
            id="webhook-url"
            type="url"
            inputMode="url"
            value={url}
            autoFocus
            placeholder="https://api.example.com/4mica/webhooks"
            error={urlError ?? issues.url}
            maxLength={2048}
            onChange={setUrl}
          />
        </FieldRow>
        <FieldRow
          title={t("developer.webhooks.descriptionLabel")}
          description={t("developer.webhooks.descriptionHint")}
          htmlFor="webhook-description"
        >
          <TextInput
            id="webhook-description"
            value={description}
            error={issues.description}
            maxLength={255}
            onChange={setDescription}
          />
        </FieldRow>
        <FieldRow
          title={t("developer.webhooks.events")}
          description={t("developer.webhooks.eventsHint")}
          required
        >
          <ComboBox
            data-testid="webhook-new-events"
            options={options}
            selectedValues={selected}
            placeholder={t("developer.webhooks.selectEvents")}
            onChange={setSelected}
          />
          {issues.events && (
            <p className="mt-2 text-danger text-xs" role="alert">
              {issues.events}
            </p>
          )}
        </FieldRow>
      </form>
    </Modal>
  );
}
