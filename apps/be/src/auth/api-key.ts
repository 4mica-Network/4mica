import type { Environment } from "@4mica/db";
import type { OwnerScope } from "@controllers/shared";
import { appLogger } from "@logger/index";
import { hashSecret } from "@utils/secrets";
import type { FastifyReply, FastifyRequest } from "fastify";
import { ENVIRONMENT_HEADER, requestedEnvironment } from "./environment";
import { findApiKeyByHash, touchApiKey } from "./repository";

export interface ApiKeyContext {
  id: string;
  ownerId: string;
  environment: Environment;
  listingId: string | null;
  agentId: string | null;
}

export interface ResourceKeyContext {
  ownerId: string;
  environment: Environment;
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
        : record.owner.banned ||
            record.owner.locked ||
            record.owner.deletedAt !== null
          ? "owner_disabled"
          : record.listing?.deletedAt || record.agent?.deletedAt
            ? "resource_deleted"
            : null;

  if (!record || reason) {
    rejected(request, reply, reason ?? "unknown", token);
    return;
  }

  if (
    request.headers[ENVIRONMENT_HEADER] !== undefined &&
    requestedEnvironment(request) !== record.environment
  ) {
    reply.code(403).send({
      error: "environment_mismatch",
      message: `This key belongs to the ${record.environment.toLowerCase()} environment.`,
    });
    return;
  }

  request.environment = record.environment;
  request.apiKey = {
    id: record.id,
    ownerId: record.ownerId,
    environment: record.environment,
    listingId: record.listingId,
    agentId: record.agentId,
  };

  void touchApiKey(record.id).catch(() => {});
};

export const requireApiKeyScope = (
  request: FastifyRequest,
  reply: FastifyReply,
): OwnerScope | null => {
  if (!request.apiKey) {
    unauthorized(reply);
    return null;
  }

  return {
    ownerId: request.apiKey.ownerId,
    environment: request.apiKey.environment,
  };
};

export const requireResourceKey = (
  request: FastifyRequest,
  reply: FastifyReply,
): ResourceKeyContext | null => {
  if (!request.apiKey) {
    unauthorized(reply);
    return null;
  }

  const { ownerId, environment, listingId, agentId } = request.apiKey;

  if (listingId) {
    return { ownerId, environment, kind: "listing", id: listingId };
  }
  if (agentId) {
    return { ownerId, environment, kind: "agent", id: agentId };
  }

  reply.code(403).send({
    error: "key_not_scoped",
    message: "This key is not tied to an API or agent.",
  });
  return null;
};
