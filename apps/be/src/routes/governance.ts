import {
  getGovernanceHandler,
  updateGovernanceHandler,
} from "@controllers/governance/index";
import { sensitiveRateLimit } from "@plugins/rate-limit";
import type { FastifyPluginCallback } from "fastify";
import { guards } from "./guards";
import { errorResponseSchema, limitedResponses } from "./schema-fragments";

const governanceSchema = {
  type: "object",
  required: ["financeRecipientIds", "auditRetentionDays"],
  properties: {
    financeRecipientIds: { type: "array", items: { type: "string" } },
    auditRetentionDays: { type: ["integer", "null"] },
  },
} as const;

const errors = {
  ...limitedResponses,
  400: errorResponseSchema,
  401: errorResponseSchema,
  403: errorResponseSchema,
  404: errorResponseSchema,
} as const;

const doc = (summary: string) => ({
  tags: ["governance"],
  summary,
  security: [{ bearerAuth: [] }],
  response: { ...errors, 200: governanceSchema },
});

export const governanceRoutes: FastifyPluginCallback = (app, _opts, done) => {
  const base = guards(app);
  const strict = {
    onRequest: base.onRequest,
    preHandler: [...base.preHandler, sensitiveRateLimit(app)],
  };

  app.get(
    "/me/organization/governance",
    {
      ...base,
      schema: doc(
        "Who gets the active organization's finance alerts, and how long its audit log is kept",
      ),
    },
    getGovernanceHandler,
  );

  app.put(
    "/me/organization/governance",
    {
      ...strict,
      schema: doc(
        "Change who gets finance alerts and how long the audit log is kept",
      ),
    },
    updateGovernanceHandler,
  );

  done();
};
