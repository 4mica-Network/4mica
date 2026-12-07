import { authenticateCliToken } from "@auth/cli-token";
import {
  activateTunnelHandler,
  closeTunnelHandler,
  createTunnelHandler,
  heartbeatTunnelHandler,
} from "@controllers/tunnels/index";
import { sensitiveRateLimit } from "@plugins/rate-limit";
import type { FastifyPluginCallback } from "fastify";
import {
  errorResponseSchema,
  idParam,
  limitedResponses,
} from "./schema-fragments";

const str = { type: "string" } as const;
const nullableStr = { type: ["string", "null"] } as const;
const int = { type: "integer" } as const;

const idParamSchema = {
  type: "object",
  required: ["id"],
  properties: { id: idParam },
} as const;

const tunnelProperties = {
  id: str,
  status: str,
  url: str,
  field: str,
  leaseExpiresAt: str,
  expiresAt: str,
  activatedAt: nullableStr,
} as const;

const tunnelSchema = {
  type: "object",
  required: ["id", "status", "url", "field", "leaseExpiresAt", "expiresAt"],
  properties: tunnelProperties,
} as const;

const createdTunnelSchema = {
  type: "object",
  required: [
    ...tunnelSchema.required,
    "domain",
    "authtoken",
    "probeToken",
    "leaseSeconds",
    "heartbeatSeconds",
  ],
  properties: {
    ...tunnelProperties,
    domain: str,
    authtoken: str,
    probeToken: str,
    leaseSeconds: int,
    heartbeatSeconds: int,
  },
} as const;

const errors = {
  ...limitedResponses,
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
  410: errorResponseSchema,
  422: errorResponseSchema,
  502: errorResponseSchema,
};

export const tunnelRoutes: FastifyPluginCallback = (app, _opts, done) => {
  const onRequest = [authenticateCliToken("tunnels:write")];
  const strict = { onRequest, preHandler: [sensitiveRateLimit(app)] };
  const base = { onRequest };

  app.post(
    "/v1/tunnels",
    {
      ...strict,
      schema: {
        tags: ["tunnels"],
        summary: "Open a tunnel to a sandbox agent or API",
        security: [{ cliTokenAuth: [] }],
        body: {
          type: "object",
          properties: {
            agent: str,
            api: str,
            field: { type: "string", enum: ["ENDPOINT", "X402_ENDPOINT"] },
          },
        },
        response: { ...errors, 201: createdTunnelSchema },
      },
    },
    createTunnelHandler,
  );

  app.post(
    "/v1/tunnels/:id/activate",
    {
      ...strict,
      schema: {
        tags: ["tunnels"],
        summary: "Point the sandbox endpoint at a tunnel once it answers",
        security: [{ cliTokenAuth: [] }],
        params: idParamSchema,
        body: {
          type: "object",
          required: ["probeToken"],
          properties: { probeToken: str },
        },
        response: { ...errors, 200: tunnelSchema },
      },
    },
    activateTunnelHandler,
  );

  app.post(
    "/v1/tunnels/:id/heartbeat",
    {
      ...base,
      schema: {
        tags: ["tunnels"],
        summary: "Keep a tunnel open",
        security: [{ cliTokenAuth: [] }],
        params: idParamSchema,
        response: { ...errors, 200: tunnelSchema },
      },
    },
    heartbeatTunnelHandler,
  );

  app.delete(
    "/v1/tunnels/:id",
    {
      ...base,
      schema: {
        tags: ["tunnels"],
        summary: "Close a tunnel and restore the sandbox endpoint",
        security: [{ cliTokenAuth: [] }],
        params: idParamSchema,
        response: { ...errors, 204: { type: "null" } },
      },
    },
    closeTunnelHandler,
  );

  done();
};
