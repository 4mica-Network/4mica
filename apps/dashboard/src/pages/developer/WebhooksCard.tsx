import { Button, EmptyState, Modal, Switch } from "@4mica/ui";
import {
  deleteWebhook,
  developerPendingKeys,
  rotateWebhookSecret,
  selectIsDeveloperPending,
  selectWebhookEvents,
  selectWebhooks,
  updateWebhook,
} from "@stores/developer";
import type { RevealSecret, Webhook } from "@stores/developer/type";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { selectProjectCan } from "@stores/project/selector";
import { PROJECT_PERMISSION } from "@stores/project/type";
import {
  ListChecks,
  Plus,
  RotateCw,
  Trash2,
  Webhook as WebhookIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ComboBox, FieldRow } from "@/components/form";
import { ListCard, ListItem } from "@/components/ListCard";
import { SectionCard } from "@/components/layout";
import { ProjectRestricted } from "@/components/Project/ProjectRestricted";
import { RowActionsMenu } from "@/components/RowActionsMenu";
import { CreateWebhookModal } from "./CreateWebhookModal";

type Open = "events" | "rotate" | "delete" | null;

function EventsModal({
  webhook,
  isOpen,
  onClose,
}: {
  webhook: Webhook;
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const events = useAppSelector(selectWebhookEvents);
  const [selected, setSelected] = useState<Array<string | number>>(
    webhook.events,
  );
  const options = useMemo(
    () => events.map((e) => ({ title: e.slug, value: e.slug })),
    [events],
  );

  return (
    <Modal
      closeLabel={t("modal.close")}
      isOpen={isOpen}
      onClose={onClose}
      title={t("developer.webhooks.editEvents")}
      description={webhook.url}
      size="md"
      data-testid={`webhook-events-modal-${webhook.id}`}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button intent="ghost" size="sm" onClick={onClose}>
            {t("confirm.cancel")}
          </Button>
          <Button
            intent="invert"
            size="sm"
            className="btn-no-lift min-w-20 text-sm"
            disabled={selected.length === 0}
            onClick={() => {
              dispatch(
                updateWebhook({
                  id: webhook.id,
                  data: { events: selected.map(String) },
                }),
              );
              onClose();
            }}
            data-testid={`webhook-events-save-${webhook.id}`}
          >
            {t("developer.webhooks.done")}
          </Button>
        </div>
      }
    >
      <FieldRow
        title={t("developer.webhooks.events")}
        description={t("developer.webhooks.eventsHint")}
      >
        <ComboBox
          data-testid={`webhook-events-${webhook.id}`}
          options={options}
          selectedValues={selected}
          placeholder={t("developer.webhooks.selectEvents")}
          onChange={setSelected}
        />
      </FieldRow>
    </Modal>
  );
}

function WebhookRow({
  webhook,
  onReveal,
}: {
  webhook: Webhook;
  onReveal: RevealSecret;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const isPending = useAppSelector(
    selectIsDeveloperPending(developerPendingKeys.webhook(webhook.id)),
  );
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const enabled = webhook.status === "ENABLED";

  return (
    <>
      <ListItem
        data-testid={`webhook-row-${webhook.id}`}
        title={webhook.url}
        hint={t("developer.webhooks.eventCount", {
          count: webhook.events.length,
        })}
        actions={
          <>
            <Switch
              data-testid={`webhook-${webhook.id}`}
              aria-label={t("developer.webhooks.toggle", { url: webhook.url })}
              initialState={enabled}
              disabled={isPending}
              onToggle={(next) =>
                dispatch(
                  updateWebhook({
                    id: webhook.id,
                    data: { status: next ? "ENABLED" : "DISABLED" },
                  }),
                )
              }
            />
            <RowActionsMenu
              label={t("developer.actionsFor", { name: webhook.url })}
              disabled={isPending}
              width="w-48"
              data-testid={`webhook-menu-${webhook.id}`}
            >
              <RowActionsMenu.Item
                icon={ListChecks}
                onSelect={() => setOpen("events")}
              >
                {t("developer.webhooks.editEvents")}
              </RowActionsMenu.Item>
              <RowActionsMenu.Item
                icon={RotateCw}
                onSelect={() => setOpen("rotate")}
              >
                {t("developer.webhooks.rotate")}
              </RowActionsMenu.Item>
              <RowActionsMenu.Item
                icon={Trash2}
                tone="danger"
                onSelect={() => setOpen("delete")}
              >
                {t("confirm.delete")}
              </RowActionsMenu.Item>
            </RowActionsMenu>
          </>
        }
      />

      {open === "events" && (
        <EventsModal webhook={webhook} isOpen onClose={close} />
      )}

      <ConfirmDialog
        isOpen={open === "rotate"}
        title={t("developer.webhooks.rotateConfirm")}
        confirmLabel={t("developer.webhooks.rotate")}
        isPending={isPending}
        onConfirm={() => {
          dispatch(rotateWebhookSecret({ id: webhook.id }, onReveal));
          close();
        }}
        onClose={close}
      >
        <p>{t("developer.webhooks.rotateConsequence")}</p>
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={open === "delete"}
        title={t("developer.webhooks.deleteConfirm", { url: webhook.url })}
        confirmLabel={t("confirm.delete")}
        isPending={isPending}
        onConfirm={() => {
          dispatch(deleteWebhook({ id: webhook.id }));
          close();
        }}
        onClose={close}
      >
        <p>{t("confirm.irreversible")}</p>
      </ConfirmDialog>
    </>
  );
}

export function WebhooksCard({ onReveal }: { onReveal: RevealSecret }) {
  const { t } = useTranslation();
  const webhooks = useAppSelector(selectWebhooks);
  const canWrite = useAppSelector(
    selectProjectCan(PROJECT_PERMISSION.RESOURCES_WRITE),
  );
  const [creating, setCreating] = useState(false);

  return (
    <SectionCard
      title={t("developer.webhooks.title")}
      description={t("developer.webhooks.description")}
      action={
        canWrite && (
          <Button
            type="button"
            intent="invert"
            size="sm"
            className="btn-no-lift"
            icon={<Plus aria-hidden="true" className="h-4 w-4" />}
            onClick={() => setCreating(true)}
            data-testid="webhook-create"
          >
            {t("developer.webhooks.create")}
          </Button>
        )
      }
    >
      <ProjectRestricted>
        {webhooks.length === 0 ? (
          <EmptyState
            variant="plain"
            size="sm"
            icon={<WebhookIcon className="h-5 w-5" />}
            title={t("developer.webhooks.emptyTitle")}
            description={t("developer.webhooks.emptyDescription")}
            data-testid="webhooks"
          />
        ) : (
          <ListCard data-testid="webhooks-list">
            {webhooks.map((webhook) => (
              <WebhookRow
                key={webhook.id}
                webhook={webhook}
                onReveal={onReveal}
              />
            ))}
          </ListCard>
        )}
      </ProjectRestricted>

      <CreateWebhookModal
        isOpen={creating}
        onClose={() => setCreating(false)}
        onReveal={onReveal}
      />
    </SectionCard>
  );
}
