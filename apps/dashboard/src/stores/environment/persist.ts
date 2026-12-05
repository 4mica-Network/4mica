import type { Environment } from "./type";

export const ENVIRONMENT_STORAGE_KEY = "4mica.environment";

export const readEnvironment = (): Environment => {
  try {
    return localStorage.getItem(ENVIRONMENT_STORAGE_KEY) === "sandbox"
      ? "sandbox"
      : "production";
  } catch {
    return "production";
  }
};

export const writeEnvironment = (environment: Environment): void => {
  try {
    localStorage.setItem(ENVIRONMENT_STORAGE_KEY, environment);
  } catch {}
};
