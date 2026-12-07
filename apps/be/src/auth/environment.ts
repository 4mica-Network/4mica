import type { Environment } from "@4mica/db";
import type { FastifyReply, FastifyRequest } from "fastify";

export const ENVIRONMENT_HEADER = "x-environment";

declare module "fastify" {
  interface FastifyRequest {
    environment: Environment;
  }
}

const BY_NAME: ReadonlyMap<string, Environment> = new Map([
  ["sandbox", "SANDBOX"],
  ["production", "PRODUCTION"],
]);

export const parseEnvironment = (
  raw: string | string[] | undefined,
): Environment | null => {
  if (raw === undefined) {
    return "PRODUCTION";
  }
  if (Array.isArray(raw)) {
    return null;
  }
  const value = raw.trim().toLowerCase();
  return value === "" ? "PRODUCTION" : (BY_NAME.get(value) ?? null);
};

export const requestedEnvironment = (request: FastifyRequest) =>
  parseEnvironment(request.headers[ENVIRONMENT_HEADER]);

export const resolveEnvironment = async (
  request: FastifyRequest,
  reply: FastifyReply,
) => {
  if (request.method === "OPTIONS") {
    return;
  }

  const environment = requestedEnvironment(request);
  if (!environment) {
    return reply.code(400).send({
      error: "invalid_environment",
      message: "The x-environment header must be `sandbox` or `production`.",
    });
  }

  request.environment = environment;
};
