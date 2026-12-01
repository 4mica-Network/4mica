import {
  financePendingKeys,
  savePolicy,
  selectFinanceIssues,
  selectIsFinancePending,
} from "@stores/finance";
import type { SpendingPolicy } from "@stores/finance/type";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { EditableCard } from "@/components/EditableCard";
import {
  draftFrom,
  type PolicyDraft,
  type PolicyErrorKey,
  toPolicyInput,
  validatePolicy,
} from "@/pages/spending-policies/form";
import { usePolicyFields } from "@/pages/spending-policies/usePolicyFields";

type Section = "main" | "advanced";

const SECTION_FIELDS: Record<Section, readonly (keyof PolicyDraft)[]> = {
  main: [
    "name",
    "mode",
    "scope",
    "projectId",
    "agentId",
    "apiKeyId",
    "token",
    "perPaymentLimit",
    "dailyLimit",
    "monthlyLimit",
  ],
  advanced: [
    "approvalThreshold",
    "approvalsRequired",
    "allowedRecipients",
    "alertThresholds",
  ],
};

const SECTION_ERRORS: Record<Section, readonly PolicyErrorKey[]> = {
  main: [...SECTION_FIELDS.main, "limits"],
  advanced: SECTION_FIELDS.advanced,
};

const pick = (draft: PolicyDraft, section: Section): Partial<PolicyDraft> =>
  Object.fromEntries(SECTION_FIELDS[section].map((key) => [key, draft[key]]));

export function PolicySettings({
  policy,
  simple,
}: {
  policy: SpendingPolicy;
  simple: boolean;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const issues = useAppSelector(selectFinanceIssues);
  const isSaving = useAppSelector(
    selectIsFinancePending(financePendingKeys.savePolicy),
  );
  const [saving, setSaving] = useState<Section | null>(null);
  const [draft, setDraft] = useState<PolicyDraft>(() => draftFrom(policy));
  const base = useRef(draftFrom(policy));

  useEffect(() => {
    const previous = base.current;
    const next = draftFrom(policy);
    base.current = next;
    setDraft((current) => {
      const merged = { ...current };
      for (const key of Object.keys(next) as (keyof PolicyDraft)[]) {
        if (current[key] === previous[key]) {
          merged[key] = next[key] as never;
        }
      }
      return merged;
    });
  }, [policy]);

  useEffect(() => {
    if (!isSaving) {
      setSaving(null);
    }
  }, [isSaving]);

  const candidate = (section: Section): PolicyDraft => ({
    ...base.current,
    ...pick(draft, section),
  });
  const isDirty = (section: Section) =>
    SECTION_FIELDS[section].some((key) => draft[key] !== base.current[key]);
  const errorsOf = (section: Section) => {
    const errors = validatePolicy(candidate(section), t);
    return SECTION_ERRORS[section].filter((key) => errors[key]);
  };
  const sectionOf = (key: PolicyErrorKey): Section =>
    SECTION_ERRORS.main.includes(key) ? "main" : "advanced";

  const shown = (key: PolicyErrorKey) => {
    const section = sectionOf(key);
    const errors = isDirty(section)
      ? validatePolicy(candidate(section), t)
      : {};
    return errors[key] ?? issues[key];
  };

  const fields = usePolicyFields({
    draft,
    setDraft,
    shown,
    simple,
    policy,
    idPrefix: "policy-edit",
  });

  const save = (section: Section) => {
    setSaving(section);
    dispatch(
      savePolicy({ id: policy.id, data: toPolicyInput(candidate(section)) }),
    );
  };

  const reset = (section: Section) =>
    setDraft((current) => ({ ...current, ...pick(base.current, section) }));

  const offersApprovals = !simple || Boolean(policy.approvalThreshold);

  return (
    <>
      <EditableCard
        title={t("finance.policy.detail.settings")}
        description={t("finance.policy.detail.settingsHint")}
        isDirty={isDirty("main")}
        isInvalid={errorsOf("main").length > 0}
        isSaving={saving === "main"}
        onSave={() => save("main")}
        onReset={() => reset("main")}
      >
        <div data-testid="policy-settings">
          {fields.name}
          {fields.mode}
          {fields.target}
          {fields.limits}
        </div>
      </EditableCard>

      <EditableCard
        title={t("finance.policy.advanced")}
        description={t(
          offersApprovals
            ? "finance.policy.detail.advancedHint"
            : "finance.policy.detail.advancedHintPersonal",
        )}
        isDirty={isDirty("advanced")}
        isInvalid={errorsOf("advanced").length > 0}
        isSaving={saving === "advanced"}
        onSave={() => save("advanced")}
        onReset={() => reset("advanced")}
      >
        <div data-testid="policy-advanced">
          {offersApprovals && fields.approvals}
          {fields.recipients}
          {fields.alerts}
        </div>
      </EditableCard>
    </>
  );
}
