import type { RootState } from "@stores/index";

export const selectEnvironment = (state: RootState) =>
  state.environment.environment;

export const selectIsSandbox = (state: RootState) =>
  state.environment.environment === "sandbox";
