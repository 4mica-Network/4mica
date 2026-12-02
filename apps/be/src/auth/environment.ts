import { type EnvironmentKind, prisma } from "@4mica/db";
import type { FastifyRequest } from "fastify";
import type { Tenant } from "./tenant";

export const ENVIRONMENT_HEADER = "x-environment";

export interface EnvironmentScope extends Tenant {
  environmentId: string;
  environment: EnvironmentKind;
}

const ENVIRONMENTS: Readonly<Record<string, EnvironmentKind>> = {
  sandbox: "SANDBOX",
  production: "PRODUCTION",
};

export const requestedEnvironment = (
  request: FastifyRequest,
): EnvironmentKind | null => {
  const raw = request.headers[ENVIRONMENT_HEADER];
  if (raw === undefined) {
    return "SANDBOX";
  }
  const value = Array.isArray(raw) ? "" : raw.trim().toLowerCase();
  if (value === "" && !Array.isArray(raw)) {
    return "SANDBOX";
  }
  return ENVIRONMENTS[value] ?? null;
};

const lookup = async (
  request: FastifyRequest,
  tenant: Tenant,
): Promise<EnvironmentScope | null> => {
  const environment = requestedEnvironment(request);
  if (environment === null) {
    return null;
  }
  const row = await prisma.environment.findUnique({
    where: {
      organizationId_kind: { organizationId: tenant.orgId, kind: environment },
    },
    select: { id: true },
  });
  return row ? { ...tenant, environmentId: row.id, environment } : null;
};

const lookups = new WeakMap<FastifyRequest, Promise<EnvironmentScope | null>>();

export const resolveEnvironment = (
  request: FastifyRequest,
  tenant: Tenant,
): Promise<EnvironmentScope | null> => {
  const pending = lookups.get(request) ?? lookup(request, tenant);
  lookups.set(request, pending);
  return pending;
};

export const environmentsCreate = () => ({
  create: [{ kind: "SANDBOX" as const }, { kind: "PRODUCTION" as const }],
});
