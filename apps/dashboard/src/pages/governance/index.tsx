import { Button, EmptyState, Modal } from "@4mica/ui";
import {
  fetchGovernance,
  financePendingKeys,
  saveGovernance,
  selectGovernance,
  selectGovernanceStatus,
  selectIsFinancePending,
} from "@stores/finance";
import type { GovernanceSettings as Settings } from "@stores/finance/type";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import {
  selectActiveOrganization,
  selectCan,
} from "@stores/organization/selector";
import { PERMISSION } from "@stores/organization/type";
import { fetchMembers, selectMembers } from "@stores/team";
import { BellRing, Lock, Plus, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ComboBox, FieldRow, TextInput } from "@/components/form";
import { ListCard, ListItem } from "@/components/ListCard";
import { SectionCard, SectionFooter } from "@/components/layout";
import { PageSpinner } from "@/components/PageSpinner";
import { SettingsPage } from "@/components/SettingsPage";
import {
  draftFromSettings,
  type GovernanceDraft,
  toSettings,
  validateGovernance,
} from "./form";

function RecipientsModal({
  isOpen,
  settings,
  onClose,
}: {
  isOpen: boolean;
  settings: Settings;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const members = useAppSelector(selectMembers);
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    if (isOpen) {
      setSelected([...settings.financeRecipientIds]);
    }
  }, [isOpen, settings.financeRecipientIds]);

  return (
    <Modal
      closeLabel={t("modal.close")}
      isOpen={isOpen}
      onClose={onClose}
      title={t("governance.recipients.modalTitle")}
      description={t("governance.fields.recipientsHint")}
      size="md"
      data-testid="governance-recipients-modal"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button intent="ghost" size="sm" onClick={onClose}>
            {t("governance.discard")}
          </Button>
          <Button
            intent="invert"
            size="sm"
            className="btn-no-lift min-w-20 text-sm"
            onClick={() => {
              dispatch(
                saveGovernance({ ...settings, financeRecipientIds: selected }),
              );
              onClose();
            }}
            data-testid="governance-recipients-save"
          >
            {t("governance.save")}
          </Button>
        </div>
      }
    >
      <FieldRow
        title={t("governance.fields.recipients")}
        htmlFor="governance-recipients"
      >
        <ComboBox
          id="governance-recipients"
          options={members.map((member) => ({
            value: member.userId,
            title: member.name || member.email || member.userId,
          }))}
          selectedValues={selected}
          onChange={(values) => setSelected(values.map(String))}
          data-testid="governance-recipients"
        />
      </FieldRow>
    </Modal>
  );
}

function RecipientsCard({
  settings,
  canEdit,
  isSaving,
}: {
  settings: Settings;
  canEdit: boolean;
  isSaving: boolean;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const members = useAppSelector(selectMembers);
  const [editing, setEditing] = useState(false);
  const recipients = settings.financeRecipientIds.map((id) => ({
    id,
    member: members.find((member) => member.userId === id),
  }));

  const remove = (id: string) =>
    dispatch(
      saveGovernance({
        ...settings,
        financeRecipientIds: settings.financeRecipientIds.filter(
          (recipient) => recipient !== id,
        ),
      }),
    );

  return (
    <SectionCard
      title={t("governance.alerts.title")}
      description={t("governance.alerts.description")}
      data-testid="governance-alerts"
      action={
        canEdit && (
          <Button
            type="button"
            intent="invert"
            size="sm"
            className="btn-no-lift"
            icon={<Plus aria-hidden="true" className="h-4 w-4" />}
            onClick={() => setEditing(true)}
            data-testid="governance-recipients-add"
          >
            {t("governance.recipients.add")}
          </Button>
        )
      }
    >
      {recipients.length === 0 ? (
        <EmptyState
          variant="plain"
          size="sm"
          icon={<BellRing className="h-5 w-5" />}
          title={t("governance.recipients.emptyTitle")}
          description={t("governance.recipients.emptyDescription")}
          data-testid="governance-recipients-empty"
        />
      ) : (
        <ListCard data-testid="governance-recipients-list">
          {recipients.map(({ id, member }) => (
            <ListItem
              key={id}
              data-testid={`governance-recipient-${id}`}
              title={
                member?.name ||
                member?.email ||
                t("governance.recipients.formerMember")
              }
              hint={member?.email ?? member?.username ?? ""}
              actions={
                canEdit && (
                  <Button
                    type="button"
                    size="sm"
                    intent="ghost"
                    className="btn-no-lift"
                    disabled={isSaving}
                    onClick={() => remove(id)}
                    data-testid={`governance-recipient-remove-${id}`}
                  >
                    {t("governance.recipients.remove")}
                  </Button>
                )
              }
            />
          ))}
        </ListCard>
      )}

      <RecipientsModal
        isOpen={editing}
        settings={settings}
        onClose={() => setEditing(false)}
      />
    </SectionCard>
  );
}

function RetentionCard({
  settings,
  canEdit,
  isSaving,
}: {
  settings: Settings;
  canEdit: boolean;
  isSaving: boolean;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const initial = draftFromSettings(settings);
  const [draft, setDraft] = useState<GovernanceDraft>(initial);

  useEffect(() => {
    setDraft(draftFromSettings(settings));
  }, [settings]);

  const errors = validateGovernance(draft, t);
  const isDirty = draft.auditRetentionDays !== initial.auditRetentionDays;

  return (
    <SectionCard
      title={t("governance.audit.title")}
      description={t("governance.audit.description")}
      data-testid="governance-retention"
    >
      <FieldRow
        title={t("governance.fields.retention")}
        description={t("governance.fields.retentionHint")}
        htmlFor="governance-retention"
      >
        <TextInput
          id="governance-retention"
          inputMode="numeric"
          value={draft.auditRetentionDays}
          placeholder={t("governance.keepForever")}
          disabled={!canEdit}
          error={errors.auditRetentionDays}
          onChange={(value) =>
            setDraft((current) => ({ ...current, auditRetentionDays: value }))
          }
        />
      </FieldRow>

      {canEdit && (
        <SectionFooter>
          <Button
            type="button"
            intent="ghost"
            size="sm"
            disabled={!isDirty || isSaving}
            onClick={() => setDraft(initial)}
          >
            {t("governance.discard")}
          </Button>
          <Button
            type="button"
            intent="invert"
            size="sm"
            className="btn-no-lift min-w-20 text-sm"
            loading={isSaving}
            disabled={!isDirty || Object.keys(errors).length > 0}
            onClick={() =>
              dispatch(
                saveGovernance({
                  ...settings,
                  auditRetentionDays: toSettings(draft).auditRetentionDays,
                }),
              )
            }
            data-testid="governance-save"
          >
            {t("governance.save")}
          </Button>
        </SectionFooter>
      )}
    </SectionCard>
  );
}

function GovernanceForm() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const settings = useAppSelector(selectGovernance);
  const status = useAppSelector(selectGovernanceStatus);
  const canEdit = useAppSelector(selectCan(PERMISSION.GOVERNANCE_MANAGE));
  const isSaving = useAppSelector(
    selectIsFinancePending(financePendingKeys.governance),
  );

  useEffect(() => {
    dispatch(fetchGovernance());
    dispatch(fetchMembers());
  }, [dispatch]);

  if (status === "failed" && !settings) {
    return (
      <EmptyState
        icon={<TriangleAlert className="h-5 w-5" />}
        title={t("governance.loadFailed")}
        action={{
          label: t("finance.retry"),
          onClick: () => dispatch(fetchGovernance()),
        }}
        data-testid="governance-error"
      />
    );
  }
  if (!settings) {
    return <PageSpinner />;
  }

  return (
    <>
      {!canEdit && (
        <div
          className="flex items-start gap-3 rounded-lg border border-overlay/10 bg-overlay/5 px-4 py-3 text-ink-muted text-sm"
          data-testid="governance-read-only"
        >
          <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{t("governance.readOnly")}</p>
        </div>
      )}
      <RecipientsCard
        settings={settings}
        canEdit={canEdit}
        isSaving={isSaving}
      />
      <RetentionCard
        settings={settings}
        canEdit={canEdit}
        isSaving={isSaving}
      />
    </>
  );
}

export function GovernanceSettings() {
  const { t } = useTranslation();
  const organization = useAppSelector(selectActiveOrganization);
  const canRead = useAppSelector(selectCan(PERMISSION.FINANCE_READ));

  return (
    <SettingsPage
      titleKey="governance.title"
      descriptionKey="governance.description"
    >
      {!canRead || organization?.personal ? (
        <EmptyState
          icon={<Lock className="h-5 w-5" />}
          title={
            organization?.personal
              ? t("governance.personal.title")
              : t("finance.noAccess.title")
          }
          description={
            organization?.personal
              ? t("governance.personal.description")
              : t("finance.noAccess.description")
          }
          data-testid="governance-unavailable"
        />
      ) : (
        <GovernanceForm />
      )}
    </SettingsPage>
  );
}
