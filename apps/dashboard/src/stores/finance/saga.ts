import type { SpendingPolicyPage } from "@api/finance";
import * as api from "@api/finance";
import i18n from "@i18n";
import { fetchFinanceBadges } from "@stores/financeBadge/actions";
import { failureMessage } from "@stores/organization/saga";
import { definedParams, type PendingMeta, pageBeyondEnd } from "@stores/utils";
import { isNotFound, toIssueMap, toMessage } from "@utils/http-errors";
import { call, put, select, takeEvery, takeLatest } from "redux-saga/effects";
import { notifyError, notifySuccess } from "@/lib/notify";
import {
  alertUpdated,
  deletePolicySucceeded,
  fetchAlertsFailed,
  fetchAlertsPending,
  fetchAlertsSucceeded,
  fetchGovernanceFailed,
  fetchGovernancePending,
  fetchGovernanceSucceeded,
  fetchPolicies as fetchPoliciesAction,
  fetchPoliciesFailed,
  fetchPoliciesPending,
  fetchPoliciesSucceeded,
  fetchPolicyFailed,
  fetchPolicyPending,
  fetchPolicySucceeded,
  financeActionFailed,
  saveGovernanceSucceeded,
  savePolicySucceeded,
  setPolicyPage,
} from "./actions";
import actionTypes from "./actionTypes";
import { selectFinanceState } from "./selector";
import type {
  CursorList,
  FinanceState,
  FinancialAlert,
  GovernanceSettings,
  SpendingPolicy,
  SpendingPolicyInput,
} from "./type";

export const FINANCE_PAGE_SIZE = 50;

const t = (key: string, defaultValue: string) => i18n.t(key, { defaultValue });

function* fail(error: unknown, fallback: string, meta: PendingMeta) {
  const message = failureMessage(error, fallback);
  const issues = toIssueMap(error);
  yield put(financeActionFailed(message, issues, meta));
  if (Object.keys(issues).length === 0) {
    notifyError({
      title: t("store.finance.failedTitle", "Something went wrong"),
      content: message,
    });
  }
}

export function* fetchPolicies(): Generator {
  try {
    yield put(fetchPoliciesPending());
    const { policiesPage, policiesLimit } = (yield select(
      selectFinanceState,
    )) as FinanceState;
    const result = (yield call(api.getSpendingPolicies, {
      page: policiesPage,
      limit: policiesLimit,
    })) as SpendingPolicyPage;

    const lastPage = pageBeyondEnd(result);
    if (lastPage !== null) {
      yield put(setPolicyPage(lastPage));
      return;
    }

    yield put(fetchPoliciesSucceeded(result));
  } catch (error) {
    yield put(
      fetchPoliciesFailed(
        toMessage(
          error,
          t("store.finance.policiesFailed", "Couldn't load the policies."),
        ),
      ),
    );
  }
}

export function* fetchPolicy(action: {
  type: string;
  payload: { id: string };
}): Generator {
  const { id } = action.payload;
  try {
    yield put(fetchPolicyPending(id));
    const policy = (yield call(api.getSpendingPolicy, id)) as SpendingPolicy;
    yield put(fetchPolicySucceeded(policy));
  } catch (error) {
    yield put(
      fetchPolicyFailed(
        id,
        toMessage(
          error,
          t("store.finance.policyFailed", "Couldn't load the policy."),
        ),
        isNotFound(error),
      ),
    );
  }
}

export function* savePolicy(action: {
  type: string;
  payload: { id?: string; data: SpendingPolicyInput };
  meta: PendingMeta;
}): Generator {
  const { id, data } = action.payload;
  try {
    const policy = (yield call(() =>
      id ? api.updateSpendingPolicy(id, data) : api.createSpendingPolicy(data),
    )) as SpendingPolicy;
    yield put(savePolicySucceeded(policy, action.meta));
    if (!id) {
      yield put(fetchPoliciesAction());
    }
    notifySuccess({
      title: id
        ? t("store.finance.policyUpdated", "Policy updated")
        : t("store.finance.policyCreated", "Policy created"),
      content: t(
        "store.finance.policySavedBody",
        "Agents that check spending before paying will follow it from now on.",
      ),
    });
  } catch (error) {
    yield* fail(
      error,
      t("store.finance.policySaveFailed", "Couldn't save the policy."),
      action.meta,
    );
  }
}

export function* deletePolicy(action: {
  type: string;
  payload: { id: string };
  meta: PendingMeta;
}): Generator {
  try {
    yield call(() => api.deleteSpendingPolicy(action.payload.id));
    yield put(deletePolicySucceeded(action.payload.id, action.meta));
    yield put(fetchPoliciesAction());
    notifySuccess({
      title: t("store.finance.policyDeleted", "Policy deleted"),
      content: t(
        "store.finance.policyDeletedBody",
        "Its limits no longer apply.",
      ),
    });
  } catch (error) {
    yield* fail(
      error,
      t("store.finance.policyDeleteFailed", "Couldn't delete the policy."),
      action.meta,
    );
  }
}

export function* fetchAlerts(action: {
  type: string;
  payload: { append: boolean };
}): Generator {
  const { append } = action.payload;
  try {
    yield put(fetchAlertsPending(append));
    const { alerts } = (yield select(selectFinanceState)) as FinanceState;
    const result = (yield call(api.getAlerts, {
      limit: FINANCE_PAGE_SIZE,
      ...definedParams({
        cursor: append ? alerts.nextCursor : null,
        acknowledged: alerts.filters.acknowledged,
      }),
    })) as CursorList<FinancialAlert>;
    yield put(
      fetchAlertsSucceeded({
        items: result.items,
        nextCursor: result.nextCursor,
        append,
      }),
    );
  } catch (error) {
    yield put(
      fetchAlertsFailed(
        toMessage(
          error,
          t("store.finance.alertsFailed", "Couldn't load the alerts."),
        ),
      ),
    );
  }
}

export function* acknowledgeAlert(action: {
  type: string;
  payload: { id: string };
  meta: PendingMeta;
}): Generator {
  try {
    const alert = (yield call(() =>
      api.acknowledgeAlert(action.payload.id),
    )) as FinancialAlert;
    yield put(alertUpdated(alert, action.meta));
    yield put(fetchFinanceBadges());
  } catch (error) {
    yield* fail(
      error,
      t("store.finance.acknowledgeFailed", "Couldn't acknowledge the alert."),
      action.meta,
    );
  }
}

export function* fetchGovernance(): Generator {
  try {
    yield put(fetchGovernancePending());
    const settings = (yield call(api.getGovernance)) as GovernanceSettings;
    yield put(fetchGovernanceSucceeded(settings));
  } catch (error) {
    yield put(
      fetchGovernanceFailed(
        toMessage(
          error,
          t(
            "store.finance.governanceFailed",
            "Couldn't load the governance settings.",
          ),
        ),
      ),
    );
  }
}

export function* saveGovernance(action: {
  type: string;
  payload: GovernanceSettings;
  meta: PendingMeta;
}): Generator {
  try {
    const settings = (yield call(() =>
      api.updateGovernance(action.payload),
    )) as GovernanceSettings;
    yield put(saveGovernanceSucceeded(settings, action.meta));
    notifySuccess({
      title: t("store.finance.governanceSaved", "Governance updated"),
      content: t(
        "store.finance.governanceSavedBody",
        "New requests follow these rules from now on.",
      ),
    });
  } catch (error) {
    yield* fail(
      error,
      t(
        "store.finance.governanceSaveFailed",
        "Couldn't save the governance settings.",
      ),
      action.meta,
    );
  }
}

export default [
  takeLatest(
    [actionTypes.FETCH_POLICIES_REQUESTED, actionTypes.SET_POLICY_PAGE],
    fetchPolicies,
  ),
  takeLatest(actionTypes.FETCH_POLICY_REQUESTED, fetchPolicy),
  takeEvery(actionTypes.SAVE_POLICY_REQUESTED, savePolicy),
  takeEvery(actionTypes.DELETE_POLICY_REQUESTED, deletePolicy),
  takeLatest(actionTypes.FETCH_ALERTS_REQUESTED, fetchAlerts),
  takeEvery(actionTypes.ACKNOWLEDGE_ALERT_REQUESTED, acknowledgeAlert),
  takeLatest(actionTypes.FETCH_GOVERNANCE_REQUESTED, fetchGovernance),
  takeEvery(actionTypes.SAVE_GOVERNANCE_REQUESTED, saveGovernance),
];
