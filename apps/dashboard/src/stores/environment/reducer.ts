import actionTypes from "./actionTypes";
import { readEnvironment } from "./persist";
import type { Environment, EnvironmentState } from "./type";

export const initialEnvironmentState = (): EnvironmentState => ({
  environment: readEnvironment(),
});

export default function environmentReducer(
  state: EnvironmentState = initialEnvironmentState(),
  action: { type: string; payload?: unknown } = { type: "" },
): EnvironmentState {
  if (action.type === actionTypes.ENVIRONMENT_SET) {
    const { environment } = action.payload as { environment: Environment };
    return { environment };
  }
  return state;
}
