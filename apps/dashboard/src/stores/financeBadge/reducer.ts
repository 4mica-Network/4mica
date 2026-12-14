import actionTypes from "./actionTypes";
import type { FinanceBadgeState } from "./type";

export const INITIAL_STATE: FinanceBadgeState = {
  unacknowledgedAlerts: 0,
  moreAlerts: false,
};

export default function financeBadgeReducer(
  state: FinanceBadgeState = INITIAL_STATE,
  action: { type: string; payload?: unknown } = { type: "" },
): FinanceBadgeState {
  if (action.type === actionTypes.FETCH_FINANCE_BADGES_SUCCEEDED) {
    return { ...state, ...(action.payload as Partial<FinanceBadgeState>) };
  }
  return state;
}
