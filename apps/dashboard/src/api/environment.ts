import { readEnvironment } from "@stores/environment/persist";
import type { Environment } from "@stores/environment/type";

export const ENVIRONMENT_HEADER = "x-environment";

let current: Environment = readEnvironment();

export const requestEnvironment = (): Environment => current;

export const setRequestEnvironment = (environment: Environment): void => {
  current = environment;
};
