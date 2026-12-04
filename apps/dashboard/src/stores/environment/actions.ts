import actionTypes from "./actionTypes";
import type { Environment } from "./type";

export const switchEnvironment = (environment: Environment) => ({
  type: actionTypes.SWITCH_ENVIRONMENT_REQUESTED,
  payload: { environment },
});

export const environmentSet = (environment: Environment) => ({
  type: actionTypes.ENVIRONMENT_SET,
  payload: { environment },
});
