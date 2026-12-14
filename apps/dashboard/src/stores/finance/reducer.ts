import { setPending } from "@stores/utils";
import actionTypes from "./actionTypes";
import type {
  AlertFilters,
  FinanceState,
  FinancialAlert,
  GovernanceSettings,
  SpendingPolicy,
} from "./type";

const POLICY_PAGE_SIZE = 20;

export const INITIAL_STATE: FinanceState = {
  policies: [],
  policiesTotal: 0,
  policiesPage: 1,
  policiesLimit: POLICY_PAGE_SIZE,
  policiesStatus: "idle",
  policiesError: null,
  policy: null,
  policyStatus: "idle",
  policyError: null,
  alerts: {
    items: [],
    nextCursor: null,
    status: "idle",
    isLoadingMore: false,
    error: null,
    filters: { acknowledged: "false" },
  },
  governance: null,
  governanceStatus: "idle",
  pending: {},
  error: null,
  issues: {},
};

interface FinanceAction {
  type: string;
  payload?: unknown;
  meta?: { pendingKey: string };
}

const messageOf = (payload: unknown, fallback: string) =>
  (payload as { message?: string } | undefined)?.message ?? fallback;

const settled = (state: FinanceState, action: FinanceAction) =>
  setPending(state.pending, action.meta?.pendingKey, false);

const replaceIn = <T extends { id: string }>(items: T[], next: T): T[] =>
  items.map((item) => (item.id === next.id ? next : item));

export default function financeReducer(
  state: FinanceState = INITIAL_STATE,
  action: FinanceAction = { type: "" },
): FinanceState {
  switch (action.type) {
    case actionTypes.FETCH_POLICIES_PENDING:
      return {
        ...state,
        policiesStatus:
          state.policiesStatus === "loaded" ? "loaded" : "loading",
        policiesError: null,
      };

    case actionTypes.FETCH_POLICIES_SUCCEEDED: {
      const { items, total, page } = action.payload as {
        items: SpendingPolicy[];
        total: number;
        page: number;
      };
      return {
        ...state,
        policies: items,
        policiesTotal: total,
        policiesPage: page,
        policiesStatus: "loaded",
        policiesError: null,
      };
    }

    case actionTypes.SET_POLICY_PAGE:
      return {
        ...state,
        policiesPage: Math.max(1, (action.payload as { page: number }).page),
      };

    case actionTypes.FETCH_POLICY_PENDING: {
      const { id } = action.payload as { id: string };
      const keep = state.policy?.id === id;
      return {
        ...state,
        policy: keep ? state.policy : null,
        policyStatus: keep ? "loaded" : "loading",
        policyError: null,
      };
    }

    case actionTypes.FETCH_POLICY_SUCCEEDED:
      return {
        ...state,
        policy: action.payload as SpendingPolicy,
        policyStatus: "loaded",
        policyError: null,
      };

    case actionTypes.FETCH_POLICY_FAILED: {
      const { id, message, notFound } = action.payload as {
        id: string;
        message: string;
        notFound: boolean;
      };
      if (state.policy?.id === id && !notFound) {
        return state;
      }
      return {
        ...state,
        policy: null,
        policyStatus: "failed",
        policyError: notFound ? null : message,
      };
    }

    case actionTypes.FETCH_POLICIES_FAILED:
      return {
        ...state,
        policiesStatus: state.policiesStatus === "loaded" ? "loaded" : "failed",
        policiesError: messageOf(action.payload, "Failed to load policies."),
      };

    case actionTypes.SAVE_POLICY_REQUESTED:
    case actionTypes.DELETE_POLICY_REQUESTED:
    case actionTypes.ACKNOWLEDGE_ALERT_REQUESTED:
    case actionTypes.SAVE_GOVERNANCE_REQUESTED:
      return {
        ...state,
        pending: setPending(state.pending, action.meta?.pendingKey, true),
        error: null,
        issues: {},
      };

    case actionTypes.SAVE_POLICY_SUCCEEDED: {
      const policy = action.payload as SpendingPolicy;
      return {
        ...state,
        policies: replaceIn(state.policies, policy),
        policy: state.policy?.id === policy.id ? policy : state.policy,
        pending: settled(state, action),
      };
    }

    case actionTypes.DELETE_POLICY_SUCCEEDED: {
      const { id } = action.payload as { id: string };
      return {
        ...state,
        policies: state.policies.filter((item) => item.id !== id),
        policy: state.policy?.id === id ? null : state.policy,
        pending: settled(state, action),
      };
    }

    case actionTypes.FETCH_ALERTS_PENDING: {
      const { append } = action.payload as { append: boolean };
      const { alerts } = state;
      return {
        ...state,
        alerts: append
          ? { ...alerts, isLoadingMore: true, error: null }
          : {
              ...alerts,
              status: alerts.status === "loaded" ? "loaded" : "loading",
              error: null,
            },
      };
    }

    case actionTypes.FETCH_ALERTS_SUCCEEDED: {
      const { items, nextCursor, append } = action.payload as {
        items: FinancialAlert[];
        nextCursor: string | null;
        append: boolean;
      };
      return {
        ...state,
        alerts: {
          ...state.alerts,
          items: append ? [...state.alerts.items, ...items] : items,
          nextCursor,
          status: "loaded",
          isLoadingMore: false,
          error: null,
        },
      };
    }

    case actionTypes.FETCH_ALERTS_FAILED: {
      const { alerts } = state;
      return {
        ...state,
        alerts: {
          ...alerts,
          status: alerts.status === "loaded" ? "loaded" : "failed",
          isLoadingMore: false,
          error: messageOf(action.payload, "Failed to load alerts."),
        },
      };
    }

    case actionTypes.SET_ALERT_FILTERS:
      return {
        ...state,
        alerts: {
          ...state.alerts,
          filters: {
            ...state.alerts.filters,
            ...(action.payload as Partial<AlertFilters>),
          },
          nextCursor: null,
        },
      };

    case actionTypes.ALERT_UPDATED:
      return {
        ...state,
        alerts: {
          ...state.alerts,
          items: replaceIn(
            state.alerts.items,
            action.payload as FinancialAlert,
          ),
        },
        pending: settled(state, action),
      };

    case actionTypes.FETCH_GOVERNANCE_PENDING:
      return {
        ...state,
        governanceStatus:
          state.governanceStatus === "loaded" ? "loaded" : "loading",
      };

    case actionTypes.FETCH_GOVERNANCE_SUCCEEDED:
      return {
        ...state,
        governance: action.payload as GovernanceSettings,
        governanceStatus: "loaded",
      };

    case actionTypes.FETCH_GOVERNANCE_FAILED:
      return {
        ...state,
        governanceStatus:
          state.governanceStatus === "loaded" ? "loaded" : "failed",
        error: messageOf(action.payload, "Failed to load governance."),
      };

    case actionTypes.SAVE_GOVERNANCE_SUCCEEDED:
      return {
        ...state,
        governance: action.payload as GovernanceSettings,
        pending: settled(state, action),
      };

    case actionTypes.FINANCE_ACTION_FAILED: {
      const payload = action.payload as {
        message?: string;
        issues?: Record<string, string>;
      };
      return {
        ...state,
        pending: settled(state, action),
        error: payload?.message ?? "Something went wrong.",
        issues: payload?.issues ?? {},
      };
    }

    case actionTypes.CLEAR_FINANCE_ISSUES:
      return { ...state, error: null, issues: {} };

    default:
      return state;
  }
}
