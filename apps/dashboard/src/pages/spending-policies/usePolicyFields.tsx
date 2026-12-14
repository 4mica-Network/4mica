import {
  POLICY_SCOPES,
  type PolicyScope,
  type SpendingPolicy,
} from "@stores/finance/type";
import { type Dispatch, type SetStateAction, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { tokenKey, tokenLabel, tokenOptions } from "@/components/Finance/token";
import { FieldRow, Select, TextInput } from "@/components/form";
import { useEnvironmentNetworks } from "@/hooks/useNetworkOptions";
import { AMOUNT_FIELDS, type PolicyDraft, type PolicyErrorKey } from "./form";
import { useAgentOptions } from "./useAgentOptions";

const AMOUNT_PLACEHOLDERS: Record<(typeof AMOUNT_FIELDS)[number], string> = {
  dailyLimit: "100",
  monthlyLimit: "2000",
};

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
  const agents = useAgentOptions(draft.scope);
  const tokens = useTokenChoices(policy);

  const set = <K extends keyof PolicyDraft>(key: K, value: PolicyDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const id = (name: string) => `${idPrefix}-${name}`;
  const hasToken = draft.token !== "";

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

  const target = (
    <>
      <FieldRow title={t("finance.policy.fields.scope")} htmlFor={id("scope")}>
        <Select
          id={id("scope")}
          value={draft.scope}
          options={POLICY_SCOPES.map((scope) => ({
            value: scope,
            title: t(scopeLabelKey(scope, simple)),
          }))}
          onChange={(value) =>
            setDraft((current) => ({
              ...current,
              scope: value as PolicyScope,
              agentId: "",
            }))
          }
        />
      </FieldRow>

      {draft.scope === "AGENT" && (
        <FieldRow
          title={t("finance.policy.fields.agent")}
          htmlFor={id("agent")}
          required
        >
          <Select
            id={id("agent")}
            value={draft.agentId}
            options={withCurrent(agents.options, draft.agentId)}
            placeholder={
              agents.loading ? t("finance.policy.loadingTargets") : undefined
            }
            error={shown("agentId")}
            hasSearch
            onChange={(value) => set("agentId", value)}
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
      {AMOUNT_FIELDS.map(amount)}
      {shown("limits") && (
        <p className="text-danger text-xs" role="alert">
          {shown("limits")}
        </p>
      )}
    </>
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

  return { name, target, limits, alerts };
}
