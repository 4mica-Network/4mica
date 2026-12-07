import { usageError } from "../errors.js";

export const ENVIRONMENTS = ["sandbox", "production"] as const;

export type Environment = (typeof ENVIRONMENTS)[number];

export const DEFAULT_ENVIRONMENT: Environment = "production";

export interface ResolvedEnvironment {
  value: Environment;
  source: "flag" | "config" | "default";
}

export function isEnvironment(value: string): value is Environment {
  return (ENVIRONMENTS as readonly string[]).includes(value);
}

export function parseEnvironment(value: string): Environment {
  const name = value.trim().toLowerCase();
  if (isEnvironment(name)) return name;
  throw usageError(`unknown environment "${value}"`, {
    code: "UNKNOWN_ENVIRONMENT",
    suggestions: [`use one of: ${ENVIRONMENTS.join(", ")}`],
  });
}

export function resolveEnvironment(
  flag: string | undefined,
  stored: string | undefined,
): ResolvedEnvironment {
  if (flag !== undefined) {
    return { value: parseEnvironment(flag), source: "flag" };
  }
  if (stored !== undefined && isEnvironment(stored)) {
    return { value: stored, source: "config" };
  }
  return { value: DEFAULT_ENVIRONMENT, source: "default" };
}
