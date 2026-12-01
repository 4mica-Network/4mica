import { Segmented } from "@4mica/ui";
import {
  POLICY_SCOPES,
  type PolicyMode,
  type PolicyScope,
  type SpendingPolicy,
} from "@stores/finance/type";
import { useAppSelector } from "@stores/hooks";
import { selectProjects } from "@stores/project/selector";
import { type Dispatch, type SetStateAction, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { tokenKey, tokenLabel, tokenOptions } from "@/components/Finance/token";
import { FieldRow, Select, TextArea, TextInput } from "@/components/form";
import { useEnvironmentNetworks } from "@/hooks/useNetworkOptions";
import { AMOUNT_FIELDS, type PolicyDraft, type PolicyErrorKey } from "./form";
import { useScopeTargets } from "./useScopeTargets";

const AMOUNT_PLACEHOLDERS: Record<(typeof AMOUNT_FIELDS)[number], string> = {
  perPaymentLimit: "5",
  dailyLimit: "100",
  monthlyLimit: "2000",
  approvalThreshold: "50",
};

const SIMPLE_SCOPES: PolicyScope[] = ["ORGANIZATION", "AGENT"];

const LIMIT_FIELDS = AMOUNT_FIELDS.filter(
  (field) => field !== "approvalThreshold",
);

export const scopeLabelKey = (scope: PolicyScope, personal: boolean): string =>
  personal && scope === "ORGANIZATION"
    ? "finance.scope.personal.ORGANIZATION"
    : `finance.scope.${scope}`;

export const useTokenChoices = (policy: SpendingPolicy | null) => {
  const networks = useEnvironmentNetworks();
  return useMemo(() => {
    const options = tokenOptions(networks);
    const current = policy?.network
      ? tokenKey(policy.network, policy.assetAddress)
      : null;
    if (current && !options.some((option) => option.value === current)) {
      options.push({
        value: current,
        title: tokenLabel(
          policy?.network ?? null,
          policy?.assetAddress ?? null,
        ),
      });
    }
    return options;
  }, [networks, policy]);
};

const withCurrent = (
  options: { value: string; title: string }[],
  current: string,
) =>
  current && !options.some((option) => option.value === current)
    ? [...options, { value: current, title: current }]
    : options;

export function usePolicyFields({
  draft,
  setDraft,
  shown,
  simple,
  policy,
  idPrefix = "policy",
}: {
  draft: PolicyDraft;
  setDraft: Dispatch<SetStateAction<PolicyDraft>>;
  shown: (key: PolicyErrorKey) => string | undefined;
  simple: boolean;
  policy: SpendingPolicy | null;
  idPrefix?: string;
}) {
  const { t } = useTranslation();
  const projects = useAppSelector(selectProjects);
  const targets = useScopeTargets(draft.scope, draft.projectId);
  const tokens = useTokenChoices(policy);

  const set = <K extends keyof PolicyDraft>(key: K, value: PolicyDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const id = (name: string) => `${idPrefix}-${name}`;
  const hasToken = draft.token !== "";
  const needsProject = draft.scope !== "ORGANIZATION" && !simple;
  const scopes = simple
    ? POLICY_SCOPES.filter(
        (scope) => SIMPLE_SCOPES.includes(scope) || scope === policy?.scope,
      )
    : POLICY_SCOPES;

  const amount = (field: (typeof AMOUNT_FIELDS)[number]) => (
    <FieldRow
      key={field}
      title={t(`finance.policy.fields.${field}`)}
      htmlFor={id(field)}
    >
      <TextInput
        id={id(field)}
        inputMode="decimal"
        value={draft[field]}
        placeholder={AMOUNT_PLACEHOLDERS[field]}
        disabled={!hasToken}
        error={shown(field)}
        onChange={(value) => set(field, value)}
      />
    </FieldRow>
  );

  const name = (
    <FieldRow
      title={t("finance.policy.fields.name")}
      htmlFor={id("name")}
      required
    >
      <TextInput
        id={id("name")}
        value={draft.name}
        maxLength={100}
        autoFocus={!policy}
        placeholder={t("finance.policy.fields.namePlaceholder")}
        error={shown("name")}
        onChange={(value) => set("name", value)}
      />
    </FieldRow>
  );

  const mode = (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <p className="font-medium text-ink-strong text-sm">
          {t("finance.policy.fields.mode")}
        </p>
        <p className="mt-0.5 text-ink-muted text-xs">
          {t(`finance.policy.modeHint.${draft.mode}`)}
        </p>
      </div>
      <div className="shrink-0">
        <Segmented<PolicyMode>
          label={t("finance.policy.fields.mode")}
          value={draft.mode}
          options={[
            { value: "ENFORCE", label: t("finance.mode.ENFORCE") },
            { value: "MONITOR", label: t("finance.mode.MONITOR") },
          ]}
          onChange={(value) => set("mode", value)}
          data-testid={id("mode")}
        />
      </div>
    </div>
  );

  const target = (
    <>
      <FieldRow title={t("finance.policy.fields.scope")} htmlFor={id("scope")}>
        <Select
          id={id("scope")}
          value={draft.scope}
          options={scopes.map((scope) => ({
            value: scope,
            title: t(scopeLabelKey(scope, simple)),
          }))}
          onChange={(value) =>
            setDraft((current) => ({
              ...current,
              scope: value as PolicyScope,
              agentId: "",
              apiKeyId: "",
            }))
          }
        />
      </FieldRow>

      {needsProject && (
        <FieldRow
          title={t("finance.policy.fields.project")}
          htmlFor={id("project")}
          required={draft.scope === "PROJECT"}
        >
          <Select
            id={id("project")}
            value={draft.projectId}
            options={withCurrent(
              projects.map((project) => ({
                value: project.id,
                title: project.name,
              })),
              draft.projectId,
            )}
            error={shown("projectId")}
            onChange={(value) =>
              setDraft((current) => ({
                ...current,
                projectId: value,
                agentId: "",
                apiKeyId: "",
              }))
            }
          />
        </FieldRow>
      )}

      {draft.scope === "AGENT" && (
        <FieldRow
          title={t("finance.policy.fields.agent")}
          htmlFor={id("agent")}
          required
        >
          <Select
            id={id("agent")}
            value={draft.agentId}
            options={withCurrent(targets.options, draft.agentId)}
            placeholder={
              targets.loading ? t("finance.policy.loadingTargets") : undefined
            }
            error={shown("agentId")}
            hasSearch
            onChange={(value) => set("agentId", value)}
          />
        </FieldRow>
      )}

      {draft.scope === "API_KEY" && (
        <FieldRow
          title={t("finance.policy.fields.apiKey")}
          htmlFor={id("api-key")}
          required
        >
          <Select
            id={id("api-key")}
            value={draft.apiKeyId}
            options={withCurrent(targets.options, draft.apiKeyId)}
            placeholder={
              targets.loading ? t("finance.policy.loadingTargets") : undefined
            }
            error={shown("apiKeyId")}
            hasSearch
            onChange={(value) => set("apiKeyId", value)}
          />
        </FieldRow>
      )}
    </>
  );

  const limits = (
    <>
      <FieldRow
        title={t("finance.policy.fields.token")}
        description={t("finance.policy.fields.tokenHint")}
        htmlFor={id("token")}
        required
      >
        <Select
          id={id("token")}
          value={draft.token}
          options={tokens}
          error={shown("token")}
          onChange={(value) => set("token", value)}
        />
      </FieldRow>
      {LIMIT_FIELDS.map(amount)}
      {shown("limits") && (
        <p className="text-danger text-xs" role="alert">
          {shown("limits")}
        </p>
      )}
    </>
  );

  const approvals = (
    <>
      {amount("approvalThreshold")}
      <FieldRow
        title={t("finance.policy.fields.approvalsRequired")}
        description={t("finance.policy.fields.approvalsRequiredHint")}
        htmlFor={id("approvals")}
      >
        <TextInput
          id={id("approvals")}
          inputMode="numeric"
          value={draft.approvalsRequired}
          error={shown("approvalsRequired")}
          onChange={(value) => set("approvalsRequired", value)}
        />
      </FieldRow>
    </>
  );

  const recipients = (
    <FieldRow
      title={t("finance.policy.fields.recipients")}
      description={t("finance.policy.fields.recipientsHint")}
      htmlFor={id("recipients")}
    >
      <TextArea
        id={id("recipients")}
        rows={3}
        spellCheck={false}
        value={draft.allowedRecipients}
        placeholder="0x…"
        error={shown("allowedRecipients")}
        onChange={(value) => set("allowedRecipients", value)}
      />
    </FieldRow>
  );

  const alerts = (
    <FieldRow
      title={t("finance.policy.fields.alerts")}
      description={t("finance.policy.fields.alertsHint")}
      htmlFor={id("alerts")}
    >
      <TextInput
        id={id("alerts")}
        value={draft.alertThresholds}
        placeholder="50, 80, 100"
        error={shown("alertThresholds")}
        onChange={(value) => set("alertThresholds", value)}
      />
    </FieldRow>
  );

  return { name, mode, target, limits, approvals, recipients, alerts };
}
