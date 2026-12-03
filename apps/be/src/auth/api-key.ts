import type { ApiKeyScope, EnvironmentKind, PaymentNetwork } from "@4mica/db";
import { environmentForNetwork } from "@4mica/rules";
import { appLogger } from "@logger/index";
import { ipAllowed } from "@utils/ip-allowlist";
import { hashSecret } from "@utils/secrets";
import type { FastifyReply, FastifyRequest } from "fastify";
import { findApiKeyByHash, touchApiKey } from "./repository";

export interface ApiKeyContext {
  id: string;
  prefix: string;
  orgId: string;
  environmentId: string;
  environment: EnvironmentKind;
  scopes: ApiKeyScope[];
  listingId: string | null;
  agentId: string | null;
}

export interface ResourceKeyContext {
  orgId: string;
  environmentId: string;
  environment: EnvironmentKind;
  kind: "listing" | "agent";
  id: string;
}

declare module "fastify" {
  interface FastifyRequest {
    apiKey: ApiKeyContext | null;
  }
}

const unauthorized = (reply: FastifyReply) =>
  reply.code(401).send({
    error: "unauthorized",
    message: "A valid API key is required. Send it as `Authorization: Bearer`.",
  });

const loggablePrefix = (token: string): string => token.slice(0, 13);

const rejected = (
  request: FastifyRequest,
  reply: FastifyReply,
  reason: string,
  token: string | null,
) => {
  appLogger.warn("API key rejected", {
    reason,
    keyPrefix: token ? loggablePrefix(token) : null,
    ip: request.ip,
    method: request.method,
    route: request.routeOptions.url ?? null,
  });
  unauthorized(reply);
};

export const bearerToken = (request: FastifyRequest): string | null => {
  const header = request.headers.authorization;
  if (typeof header !== "string") {
    return null;
  }

  const value = header.trim();
  const token =
    value.slice(0, 7).toLowerCase() === "bearer "
      ? value.slice(7).trim()
      : null;

  return token && token.length > 0 ? token : null;
};

interface IpRestrictions {
  ipAllowlist?: string[];
  organization: {
    securitySettings?: {
      ipAllowlist: string[];
      enforceIpAllowlistForApiKeys: boolean;
    } | null;
  };
}

export const ipRefusal = (
  ip: string,
  { ipAllowlist = [], organization }: IpRestrictions,
): string | null => {
  if (ipAllowlist.length > 0 && !ipAllowed(ip, ipAllowlist)) {
    return "ip_not_allowed_by_key";
  }
  const org = organization.securitySettings;
  if (
    org?.enforceIpAllowlistForApiKeys &&
    org.ipAllowlist.length > 0 &&
    !ipAllowed(ip, org.ipAllowlist)
  ) {
    return "ip_not_allowed_by_organization";
  }
  return null;
};

export const authenticateApiKey = async (
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> => {
  request.apiKey = null;

  const token = bearerToken(request);
  if (!token) {
    rejected(request, reply, "missing", null);
    return;
  }

  const record = await findApiKeyByHash(hashSecret(token));

  const reason = !record
    ? "unknown"
    : record.revokedAt !== null
      ? "revoked"
      : record.expiresAt !== null && record.expiresAt.getTime() <= Date.now()
        ? "expired"
        : record.organization.deletedAt !== null
          ? "organization_deleted"
          : record.listing?.deletedAt || record.agent?.deletedAt
            ? "resource_deleted"
            : ipRefusal(request.ip, record);

  if (!record || reason) {
    rejected(request, reply, reason ?? "unknown", token);
    return;
  }

  request.apiKey = {
    id: record.id,
    prefix: record.prefix,
    orgId: record.organizationId,
    environmentId: record.environmentId,
    environment: record.environment.kind,
    scopes: record.scopes,
    listingId: record.listingId,
    agentId: record.agentId,
  };

  void touchApiKey(record.id).catch(() => {});
};

export const requireApiKeyOrg = (
  request: FastifyRequest,
  reply: FastifyReply,
): string | null => {
  if (!request.apiKey) {
    unauthorized(reply);
    return null;
  }

  return request.apiKey.orgId;
};

export const requireResourceKey = (
  request: FastifyRequest,
  reply: FastifyReply,
): ResourceKeyContext | null => {
  if (!request.apiKey) {
    unauthorized(reply);
    return null;
  }

  const { orgId, environmentId, environment, listingId, agentId } =
    request.apiKey;

  if (listingId) {
    return {
      orgId,
      environmentId,
      environment,
      kind: "listing",
      id: listingId,
    };
  }
  if (agentId) {
    return { orgId, environmentId, environment, kind: "agent", id: agentId };
  }

  reply.code(403).send({
    error: "key_not_scoped",
    message: "This key is not tied to an API or agent.",
  });
  return null;
};

export const requireApiKeyScope = (
  request: FastifyRequest,
  reply: FastifyReply,
  scope: ApiKeyScope,
): ApiKeyContext | null => {
  if (!request.apiKey) {
    unauthorized(reply);
    return null;
  }

  if (!request.apiKey.scopes.includes(scope)) {
    appLogger.warn("API key lacks scope", {
      keyId: request.apiKey.id,
      scope,
      route: request.routeOptions.url ?? null,
    });
    reply.code(403).send({
      error: "insufficient_scope",
      message: `This key is not allowed to do that. It needs the ${scope} scope.`,
      scope,
    });
    return null;
  }

  return request.apiKey;
};

export const requireKeyNetwork = (
  reply: FastifyReply,
  key: Pick<ApiKeyContext, "environment">,
  network: PaymentNetwork,
): boolean => {
  if (environmentForNetwork(network) === key.environment) {
    return true;
  }
  reply.code(403).send({
    error: "environment_mismatch",
    message: `This key belongs to ${key.environment === "PRODUCTION" ? "production" : "sandbox"} and cannot be used on ${network}.`,
    issues: [{ path: "network", message: "is outside the key's environment" }],
  });
  return false;
};
