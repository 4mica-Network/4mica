import type { EnvironmentKind } from "@4mica/rules";

export const ENVIRONMENTS = ["sandbox", "production"] as const;

export type Environment = (typeof ENVIRONMENTS)[number];

export const environmentKind = (environment: Environment): EnvironmentKind =>
  environment === "production" ? "PRODUCTION" : "SANDBOX";

export interface EnvironmentState {
  environment: Environment;
}
