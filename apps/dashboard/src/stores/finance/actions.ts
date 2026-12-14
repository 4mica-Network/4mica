import type { PendingMeta } from "@stores/utils";
import actionTypes from "./actionTypes";
import type {
  AlertFilters,
  FinancialAlert,
  GovernanceSettings,
  SpendingPolicy,
  SpendingPolicyInput,
} from "./type";

export const financePendingKeys = {
  savePolicy: "savePolicy",
  policy: (id: string) => `policy:${id}`,
  alert: (id: string) => `alert:${id}`,
  governance: "governance",
} as const;

export const fetchPolicies = () => ({
  type: actionTypes.FETCH_POLICIES_REQUESTED,
});

export const fetchPoliciesPending = () => ({
  type: actionTypes.FETCH_POLICIES_PENDING,
});

export const fetchPoliciesSucceeded = (payload: {
  items: SpendingPolicy[];
  total: number;
  page: number;
}) => ({
  type: actionTypes.FETCH_POLICIES_SUCCEEDED,
  payload,
});

export const fetchPoliciesFailed = (message: string) => ({
  type: actionTypes.FETCH_POLICIES_FAILED,
  payload: { message },
});

export const setPolicyPage = (page: number) => ({
  type: actionTypes.SET_POLICY_PAGE,
  payload: { page },
});

export const fetchPolicy = (id: string) => ({
  type: actionTypes.FETCH_POLICY_REQUESTED,
  payload: { id },
});

export const fetchPolicyPending = (id: string) => ({
  type: actionTypes.FETCH_POLICY_PENDING,
  payload: { id },
});

export const fetchPolicySucceeded = (policy: SpendingPolicy) => ({
  type: actionTypes.FETCH_POLICY_SUCCEEDED,
  payload: policy,
});

export const fetchPolicyFailed = (
  id: string,
  message: string,
  notFound: boolean,
) => ({
  type: actionTypes.FETCH_POLICY_FAILED,
  payload: { id, message, notFound },
});

export const savePolicy = (payload: {
  id?: string;
  data: SpendingPolicyInput;
}) => ({
  type: actionTypes.SAVE_POLICY_REQUESTED,
  payload,
  meta: { pendingKey: financePendingKeys.savePolicy },
});

export const savePolicySucceeded = (
  policy: SpendingPolicy,
  meta: PendingMeta,
) => ({
  type: actionTypes.SAVE_POLICY_SUCCEEDED,
  payload: policy,
  meta,
});

export const deletePolicy = (payload: { id: string }) => ({
  type: actionTypes.DELETE_POLICY_REQUESTED,
  payload,
  meta: { pendingKey: financePendingKeys.policy(payload.id) },
});

export const deletePolicySucceeded = (id: string, meta: PendingMeta) => ({
  type: actionTypes.DELETE_POLICY_SUCCEEDED,
  payload: { id },
  meta,
});

export const fetchAlerts = (options: { append?: boolean } = {}) => ({
  type: actionTypes.FETCH_ALERTS_REQUESTED,
  payload: { append: Boolean(options.append) },
});

export const fetchAlertsPending = (append: boolean) => ({
  type: actionTypes.FETCH_ALERTS_PENDING,
  payload: { append },
});

export const fetchAlertsSucceeded = (payload: {
  items: FinancialAlert[];
  nextCursor: string | null;
  append: boolean;
}) => ({
  type: actionTypes.FETCH_ALERTS_SUCCEEDED,
  payload,
});

export const fetchAlertsFailed = (message: string) => ({
  type: actionTypes.FETCH_ALERTS_FAILED,
  payload: { message },
});

export const setAlertFilters = (filters: Partial<AlertFilters>) => ({
  type: actionTypes.SET_ALERT_FILTERS,
  payload: filters,
});

export const acknowledgeAlert = (payload: { id: string }) => ({
  type: actionTypes.ACKNOWLEDGE_ALERT_REQUESTED,
  payload,
  meta: { pendingKey: financePendingKeys.alert(payload.id) },
});

export const alertUpdated = (alert: FinancialAlert, meta: PendingMeta) => ({
  type: actionTypes.ALERT_UPDATED,
  payload: alert,
  meta,
});

export const fetchGovernance = () => ({
  type: actionTypes.FETCH_GOVERNANCE_REQUESTED,
});

export const fetchGovernancePending = () => ({
  type: actionTypes.FETCH_GOVERNANCE_PENDING,
});

export const fetchGovernanceSucceeded = (settings: GovernanceSettings) => ({
  type: actionTypes.FETCH_GOVERNANCE_SUCCEEDED,
  payload: settings,
});

export const fetchGovernanceFailed = (message: string) => ({
  type: actionTypes.FETCH_GOVERNANCE_FAILED,
  payload: { message },
});

export const saveGovernance = (payload: GovernanceSettings) => ({
  type: actionTypes.SAVE_GOVERNANCE_REQUESTED,
  payload,
  meta: { pendingKey: financePendingKeys.governance },
});

export const saveGovernanceSucceeded = (
  settings: GovernanceSettings,
  meta: PendingMeta,
) => ({
  type: actionTypes.SAVE_GOVERNANCE_SUCCEEDED,
  payload: settings,
  meta,
});

export const financeActionFailed = (
  message: string,
  issues: Record<string, string>,
  meta: PendingMeta,
) => ({
  type: actionTypes.FINANCE_ACTION_FAILED,
  payload: { message, issues },
  meta,
});

export const clearFinanceIssues = () => ({
  type: actionTypes.CLEAR_FINANCE_ISSUES,
});
