import { Button, Modal } from "@4mica/ui";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import {
  runSecurityOp,
  securityPendingKeys,
  selectIsSecurityPending,
  selectSecurityFailure,
} from "@stores/security";
import type { RevealedSecuritySecret } from "@stores/security/type";
import { type FormEvent, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { FieldRow, TextInput } from "@/components/form";
import { useOnSuccess } from "@/hooks/useOnSuccess";
import { backfillBounds, isHttpsUrl, parsePrefixes } from "./snippet";

export function CreateStreamModal({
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
  const key = securityPendingKeys.op("createStream");
  const isCreating = useAppSelector(selectIsSecurityPending(key));
  const failure = useAppSelector(selectSecurityFailure(key));
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [prefixes, setPrefixes] = useState("");
  const [backfillFrom, setBackfillFrom] = useState("");
  const bounds = backfillBounds();

  useEffect(() => {
    if (isOpen) {
      setName("");
      setUrl("");
      setPrefixes("");
      setBackfillFrom("");
    }
  }, [isOpen]);

  useOnSuccess(isCreating, failure !== null, onClose);

  const urlError =
    url.trim() && !isHttpsUrl(url.trim())
      ? t("security.streams.errors.https")
      : failure?.issues.url;
  const backfillError =
    backfillFrom && (backfillFrom < bounds.min || backfillFrom > bounds.max)
      ? t("security.streams.errors.backfill")
      : failure?.issues.backfillFrom;
  const canSubmit =
    name.trim() !== "" && isHttpsUrl(url.trim()) && !backfillError;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || isCreating) {
      return;
    }
    dispatch(
      runSecurityOp(
        {
          op: "createStream",
          data: {
            name: name.trim(),
            url: url.trim(),
            actionPrefixes: parsePrefixes(prefixes),
            ...(backfillFrom
              ? { backfillFrom: `${backfillFrom}T00:00:00.000Z` }
              : {}),
          },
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
      title={t("security.streams.createTitle")}
      description={t("security.streams.createDescription")}
      size="md"
      data-testid="stream-create-modal"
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
            data-testid="stream-create-submit"
          >
            {t("security.streams.create")}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} noValidate>
        <FieldRow
          title={t("security.streams.fields.name")}
          htmlFor="stream-name"
          required
        >
          <TextInput
            id="stream-name"
            value={name}
            autoFocus
            maxLength={120}
            placeholder="Splunk"
            error={failure?.issues.name}
            onChange={setName}
          />
        </FieldRow>
        <FieldRow
          title={t("security.streams.fields.url")}
          description={t("security.streams.fields.urlHint")}
          htmlFor="stream-url"
          required
        >
          <TextInput
            id="stream-url"
            type="url"
            value={url}
            placeholder="https://siem.example.com/4mica"
            error={urlError}
            onChange={setUrl}
          />
        </FieldRow>
        <FieldRow
          title={t("security.streams.fields.prefixes")}
          description={t("security.streams.fields.prefixesHint")}
          htmlFor="stream-prefixes"
        >
          <TextInput
            id="stream-prefixes"
            value={prefixes}
            placeholder="member., security."
            onChange={setPrefixes}
          />
        </FieldRow>
        <FieldRow
          title={t("security.streams.fields.backfill")}
          description={t("security.streams.fields.backfillHint")}
          htmlFor="stream-backfill"
        >
          <TextInput
            id="stream-backfill"
            type="date"
            value={backfillFrom}
            error={backfillError}
            onChange={setBackfillFrom}
          />
        </FieldRow>
      </form>
    </Modal>
  );
}
