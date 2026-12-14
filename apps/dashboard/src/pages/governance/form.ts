import type { GovernanceSettings } from "@stores/finance/type";

export interface GovernanceDraft {
  financeRecipientIds: string[];
  auditRetentionDays: string;
}

export type GovernanceErrors = Partial<Record<keyof GovernanceDraft, string>>;

export const draftFromSettings = (
  settings: GovernanceSettings,
): GovernanceDraft => ({
  financeRecipientIds: [...settings.financeRecipientIds],
  auditRetentionDays:
    settings.auditRetentionDays === null
      ? ""
      : String(settings.auditRetentionDays),
});

const intIn = (raw: string, min: number, max: number) => {
  const value = Number(raw.trim());
  return (
    raw.trim() !== "" && Number.isInteger(value) && value >= min && value <= max
  );
};

export const validateGovernance = (
  draft: GovernanceDraft,
  t: (key: string, options?: Record<string, unknown>) => string,
): GovernanceErrors => {
  const errors: GovernanceErrors = {};
  if (
    draft.auditRetentionDays.trim() &&
    !intIn(draft.auditRetentionDays, 30, 3650)
  ) {
    errors.auditRetentionDays = t("governance.errors.retention");
  }
  return errors;
};

export const toSettings = (draft: GovernanceDraft): GovernanceSettings => ({
  financeRecipientIds: draft.financeRecipientIds,
  auditRetentionDays: draft.auditRetentionDays.trim()
    ? Number(draft.auditRetentionDays)
    : null,
});
