import {
  checkUsernameHandler,
  getBusinessHandler,
  getMeHandler,
  updateAccountHandler,
  updateNotificationsHandler,
  updateProfileHandler,
  upsertBusinessHandler,
} from "@controllers/me/index";
import { revalidateOnWrite } from "@plugins/playground-revalidate";
import {
  sensitiveRateLimit,
  sensitiveRateLimitWhen,
} from "@plugins/rate-limit";
import type {
  FastifyInstance,
  FastifyPluginCallback,
  FastifyRequest,
} from "fastify";
import { guards } from "./guards";
import {
  businessResponseSchema,
  errorResponseSchema,
  limitedResponses,
  meResponseSchema,
  usernameAvailabilityResponseSchema,
  userResponseSchema,
} from "./schema-fragments";

const patchOptions = (app: FastifyInstance, summary: string) => ({
  ...guards(app),
  schema: {
    tags: ["account"],
    summary,
    security: [{ bearerAuth: [] }],
    response: {
      ...limitedResponses,
      200: userResponseSchema,
      400: errorResponseSchema,
      401: errorResponseSchema,
      409: errorResponseSchema,
    },
  },
});

const CONTACT_FIELDS = ["email", "phoneNumber"];

const changesContactDetails = ({ body }: FastifyRequest): boolean =>
  typeof body === "object" &&
  body !== null &&
  CONTACT_FIELDS.some((field) => field in body);

export const meRoutes: FastifyPluginCallback = (app, _opts, done) => {
  app.get(
    "/me",
    {
      ...guards(app),
      schema: {
        tags: ["account"],
        summary: "The authenticated user with their business",
        security: [{ bearerAuth: [] }],
        response: {
          ...limitedResponses,
          200: meResponseSchema,
          401: errorResponseSchema,
        },
      },
    },
    getMeHandler,
  );

  app.get(
    "/me/username-available",
    {
      onRequest: guards(app).onRequest,
      preHandler: [...guards(app).preHandler, sensitiveRateLimit(app)],
      schema: {
        tags: ["account"],
        summary: "Whether a handle can be claimed",
        security: [{ bearerAuth: [] }],
        querystring: {
          type: "object",
          required: ["username"],
          properties: { username: { type: "string" } },
        },
        response: {
          ...limitedResponses,
          200: usernameAvailabilityResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
        },
      },
    },
    checkUsernameHandler,
  );

  app.patch(
    "/me/profile",
    {
      ...patchOptions(app, "Update public profile"),
      onResponse: revalidateOnWrite,
    },
    updateProfileHandler,
  );

  app.patch(
    "/me/account",
    {
      ...patchOptions(app, "Update account settings"),
      preHandler: [
        ...guards(app).preHandler,
        sensitiveRateLimitWhen(app, changesContactDetails),
      ],
      onResponse: revalidateOnWrite,
    },
    updateAccountHandler,
  );

  app.patch(
    "/me/notifications",
    patchOptions(app, "Update notification preferences"),
    updateNotificationsHandler,
  );

  app.get(
    "/me/business",
    {
      ...guards(app),
      schema: {
        tags: ["account"],
        summary: "The business owned by the authenticated user",
        security: [{ bearerAuth: [] }],
        response: {
          ...limitedResponses,
          200: businessResponseSchema,
          401: errorResponseSchema,
        },
      },
    },
    getBusinessHandler,
  );

  app.put(
    "/me/business",
    {
      ...guards(app),
      schema: {
        tags: ["account"],
        summary: "Create or update the business",
        security: [{ bearerAuth: [] }],
        response: {
          ...limitedResponses,
          200: businessResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
        },
      },
    },
    upsertBusinessHandler,
  );

  done();
};
