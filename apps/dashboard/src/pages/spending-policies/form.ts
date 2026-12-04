import { isDecimalAmount } from "@4mica/rules";
import type {
  PolicyScope,
  SpendingPolicy,
  SpendingPolicyInput,
} from "@stores/finance/type";
import { parseTokenKey, tokenKey } from "@/components/Finance/token";

export interface PolicyDraft {
  name: string;
  scope: PolicyScope;
  agentId: string;
  token: string;
  dailyLimit: string;
  monthlyLimit: string;
  alertThresholds: string;
}

export type PolicyErrorKey = keyof PolicyDraft | "limits";

export type PolicyErrors = Partial<Record<PolicyErrorKey, string>>;

export const AMOUNT_FIELDS = ["dailyLimit", "monthlyLimit"] as const;

const MAX_THRESHOLDS = 5;

export const emptyDraft = (): PolicyDraft => ({
  name: "",
  scope: "ORGANIZATION",
  agentId: "",
  token: "",
  dailyLimit: "",
  monthlyLimit: "",
  alertThresholds: "80, 100",
});

export const draftFrom = (policy: SpendingPolicy): PolicyDraft => ({
  name: policy.name,
  scope: policy.scope,
  agentId: policy.agentId ?? "",
  token: policy.network ? tokenKey(policy.network, policy.assetAddress) : "",
  dailyLimit: policy.dailyLimit ?? "",
  monthlyLimit: policy.monthlyLimit ?? "",
  alertThresholds: policy.alertThresholds.join(", "),
});

export const splitList = (raw: string): string[] =>
  raw
    .split(/[\s,;]+/)
    .map((value) => value.trim())
    .filter(Boolean);

export const parseThresholds = (raw: string): number[] =>
  [...new Set(splitList(raw).map(Number))].sort((a, b) => a - b);

export const validatePolicy = (
  draft: PolicyDraft,
  t: (key: string, options?: Record<string, unknown>) => string,
): PolicyErrors => {
  const errors: PolicyErrors = {};
  if (!draft.name.trim()) {
    errors.name = t("finance.policy.errors.name");
  }
  if (draft.scope === "AGENT" && !draft.agentId) {
    errors.agentId = t("finance.policy.errors.agent");
  }

  let hasAmount = false;
  for (const field of AMOUNT_FIELDS) {
    const value = draft[field].trim();
    if (!value) {
      continue;
    }
    hasAmount = true;
    if (!isDecimalAmount(value) || Number(value) <= 0) {
      errors[field] = t("finance.policy.errors.amount");
    }
  }
  if (!parseTokenKey(draft.token)) {
    errors.token = t("finance.policy.errors.tokenRequired");
  }
  if (!hasAmount) {
    errors.limits = t("finance.policy.errors.limitRequired");
  }

  const thresholds = parseThresholds(draft.alertThresholds);
  if (
    thresholds.some(
      (value) => !Number.isInteger(value) || value < 1 || value > 100,
    ) ||
    thresholds.length > MAX_THRESHOLDS
  ) {
    errors.alertThresholds = t("finance.policy.errors.thresholds", {
      max: MAX_THRESHOLDS,
    });
  }

  return errors;
};

const amountOrNull = (value: string): string | null => value.trim() || null;

export const toPolicyInput = (draft: PolicyDraft): SpendingPolicyInput => {
  const token = parseTokenKey(draft.token);
  return {
    name: draft.name.trim(),
    scope: draft.scope,
    agentId: draft.scope === "AGENT" ? draft.agentId : null,
    network: token?.network ?? null,
    assetAddress: token?.assetAddress ?? null,
    dailyLimit: token ? amountOrNull(draft.dailyLimit) : null,
    monthlyLimit: token ? amountOrNull(draft.monthlyLimit) : null,
    alertThresholds: parseThresholds(draft.alertThresholds),
  };
};
