import { resetSession } from "@stores/session";
import { call, put, select, takeLatest } from "redux-saga/effects";
import { environmentSet } from "./actions";
import actionTypes from "./actionTypes";
import { writeEnvironment } from "./persist";
import { selectEnvironment } from "./selector";
import type { Environment } from "./type";

export const KEPT_ON_ENVIRONMENT_SWITCH = [
  "user",
  "organization",
  "environment",
] as const;

export function* switchEnvironment(action: {
  type: string;
  payload: { environment: Environment };
}): Generator {
  const current = (yield select(selectEnvironment)) as Environment;
  const next = action.payload.environment;
  if (next === current) {
    return;
  }
  yield put(environmentSet(next));
  yield call(writeEnvironment, next);
  yield put(resetSession(KEPT_ON_ENVIRONMENT_SWITCH));
}

export default [
  takeLatest(actionTypes.SWITCH_ENVIRONMENT_REQUESTED, switchEnvironment),
];
