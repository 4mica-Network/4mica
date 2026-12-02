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

type Section = "main" | "alerts";

const SECTION_FIELDS: Record<Section, readonly (keyof PolicyDraft)[]> = {
  main: ["name", "scope", "agentId", "token", "dailyLimit", "monthlyLimit"],
  alerts: ["alertThresholds"],
};

const SECTION_ERRORS: Record<Section, readonly PolicyErrorKey[]> = {
  main: [...SECTION_FIELDS.main, "limits"],
  alerts: SECTION_FIELDS.alerts,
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
    SECTION_ERRORS.main.includes(key) ? "main" : "alerts";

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
          {fields.target}
          {fields.limits}
        </div>
      </EditableCard>

      <EditableCard
        title={t("finance.policy.detail.alerts")}
        description={t("finance.policy.detail.alertsHint")}
        isDirty={isDirty("alerts")}
        isInvalid={errorsOf("alerts").length > 0}
        isSaving={saving === "alerts"}
        onSave={() => save("alerts")}
        onReset={() => reset("alerts")}
      >
        <div data-testid="policy-alerts">{fields.alerts}</div>
      </EditableCard>
    </>
  );
}
