import actionTypes from "./actionTypes";
import { readEnvironment } from "./persist";
import type { Environment, EnvironmentState } from "./type";

interface EnvironmentAction {
  type: string;
  payload?: { environment?: Environment };
}

const environmentReducer = (
  state: EnvironmentState = { environment: readEnvironment() },
  action: EnvironmentAction,
): EnvironmentState =>
  action.type === actionTypes.ENVIRONMENT_SET && action.payload?.environment
    ? { environment: action.payload.environment }
    : state;

export default environmentReducer;
