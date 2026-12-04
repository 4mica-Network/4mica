import * as api from "@api/finance";
import type { CursorList, FinancialAlert } from "@stores/finance/type";
import {
  allows,
  selectActiveOrganization,
} from "@stores/organization/selector";
import {
  type OrganizationSummary,
  PERMISSION,
} from "@stores/organization/type";
import { call, put, select, takeLatest } from "redux-saga/effects";
import { fetchFinanceBadgesSucceeded } from "./actions";
import actionTypes from "./actionTypes";

export const BADGE_PAGE = 100;

export function* fetchFinanceBadges(): Generator {
  const organization = (yield select(
    selectActiveOrganization,
  )) as OrganizationSummary | null;
  if (!organization || !allows(organization, PERMISSION.FINANCE_READ)) {
    return;
  }
  const alerts = (yield call(() =>
    api.getAlerts({ acknowledged: false, limit: BADGE_PAGE }).catch(() => null),
  )) as CursorList<FinancialAlert> | null;
  if (!alerts) {
    return;
  }
  yield put(
    fetchFinanceBadgesSucceeded({
      unacknowledgedAlerts: alerts.items.length,
      moreAlerts: Boolean(alerts.nextCursor),
    }),
  );
}

export default [
  takeLatest(actionTypes.FETCH_FINANCE_BADGES_REQUESTED, fetchFinanceBadges),
];
