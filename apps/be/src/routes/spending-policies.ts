import {
  createSpendingPolicyHandler,
  deleteSpendingPolicyHandler,
  getSpendingPolicyHandler,
  listSpendingPoliciesHandler,
  updateSpendingPolicyHandler,
} from "@controllers/spending-policies/index";
import { sensitiveRateLimit } from "@plugins/rate-limit";
import type { FastifyPluginCallback } from "fastify";
import { guards } from "./guards";
import {
  errorResponseSchema,
  idParam,
  limitedResponses,
} from "./schema-fragments";

const str = { type: "string" } as const;
const nullStr = { type: "string", nullable: true } as const;
const date = { type: "string", format: "date-time" } as const;
const scopes = ["ORGANIZATION", "AGENT"];
const networks = ["BASE", "BASE_SEPOLIA", "ETHEREUM_SEPOLIA"];

const policySchema = {
  type: "object",
  required: ["id", "name", "scope", "enabled"],
  properties: {
    id: str,
    name: str,
    scope: { type: "string", enum: scopes },
    agentId: nullStr,
    network: { type: "string", nullable: true, enum: [...networks, null] },
    assetAddress: nullStr,
    dailyLimit: nullStr,
    monthlyLimit: nullStr,
    alertThresholds: { type: "array", items: { type: "integer" } },
    enabled: { type: "boolean" },
    createdAt: date,
    updatedAt: date,
    createdBy: {
      type: "object",
      nullable: true,
      properties: { id: str, name: str },
    },
    usage: {
      type: "object",
      nullable: true,
      properties: {
        asset: {
          type: "object",
          properties: { network: str, assetAddress: nullStr },
        },
        spentToday: str,
        spentThisMonth: str,
      },
    },
  },
} as const;

const idParamSchema = {
  type: "object",
  required: ["id"],
  properties: { id: idParam },
} as const;

const writeResponses = {
  ...limitedResponses,
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
  409: errorResponseSchema,
} as const;

export const spendingPolicyRoutes: FastifyPluginCallback = (
  app,
  _opts,
  done,
) => {
  const base = guards(app);
  const strict = {
    onRequest: base.onRequest,
    preHandler: [...base.preHandler, sensitiveRateLimit(app)],
  };

  app.get(
    "/me/spending-policies",
    {
      ...base,
      schema: {
        tags: ["spending-policies"],
        summary: "List spending policies with their current usage",
        description:
          "Policies only monitor spending. Usage windows are UTC days and months, counted from payments sellers report from your wallets; an agent policy counts its agent's payer wallet.",
        security: [{ bearerAuth: [] }],
        querystring: {
          type: "object",
          properties: {
            scope: { type: "string", enum: scopes },
            page: { type: "integer", minimum: 1 },
            limit: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
        response: {
          ...limitedResponses,
          200: {
            type: "object",
            required: ["items", "total", "page", "limit"],
            properties: {
              items: { type: "array", items: policySchema },
              total: { type: "integer" },
              page: { type: "integer" },
              limit: { type: "integer" },
            },
          },
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    listSpendingPoliciesHandler,
  );

  app.get(
    "/me/spending-policies/:id",
    {
      ...base,
      schema: {
        tags: ["spending-policies"],
        summary: "Get one spending policy with its current usage",
        security: [{ bearerAuth: [] }],
        params: idParamSchema,
        response: {
          ...limitedResponses,
          200: policySchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    getSpendingPolicyHandler,
  );

  app.post(
    "/me/spending-policies",
    {
      ...strict,
      schema: {
        tags: ["spending-policies"],
        summary: "Create a spending policy",
        description:
          "Raises a budget alert as reported spending reaches each alert threshold of its daily or monthly limit. Nothing is refused or held.",
        security: [{ bearerAuth: [] }],
        response: { ...writeResponses, 201: policySchema },
      },
    },
    createSpendingPolicyHandler,
  );

  app.patch(
    "/me/spending-policies/:id",
    {
      ...strict,
      schema: {
        tags: ["spending-policies"],
        summary: "Change a spending policy",
        description: "Scope and target cannot change.",
        security: [{ bearerAuth: [] }],
        params: idParamSchema,
        response: { ...writeResponses, 200: policySchema },
      },
    },
    updateSpendingPolicyHandler,
  );

  app.delete(
    "/me/spending-policies/:id",
    {
      ...strict,
      schema: {
        tags: ["spending-policies"],
        summary: "Delete a spending policy",
        security: [{ bearerAuth: [] }],
        params: idParamSchema,
        response: { ...writeResponses, 204: { type: "null" } },
      },
    },
    deleteSpendingPolicyHandler,
  );

  done();
};
