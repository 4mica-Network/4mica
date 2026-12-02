import type { ApiKeyScope } from "@4mica/db";
import {
  futureTimestamp,
  publicHttpsUrl,
  singleLine,
} from "@controllers/schema-primitives";
import { IpAllowlistSchema } from "@controllers/security/schema";
import { isKnownEvent } from "@utils/webhook-events";
import * as v from "valibot";

const name = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.maxLength(120),
  singleLine,
);

const eventList = v.pipe(
  v.array(
    v.pipe(
      v.string(),
      v.check(isKnownEvent, "is not a supported webhook event"),
    ),
  ),
  v.minLength(1, "select at least one event"),
  v.transform((events) => [...new Set(events)]),
);

const webhookUrl = publicHttpsUrl(2048);

export const DEFAULT_API_KEY_SCOPES = [
  "PAYMENTS_WRITE",
  "CUSTOMERS_READ",
  "RESOURCE_READ",
] as const satisfies readonly ApiKeyScope[];

export const API_KEY_SCOPES = DEFAULT_API_KEY_SCOPES;

export const apiKeyScopes = v.pipe(
  v.array(v.picklist(API_KEY_SCOPES)),
  v.minLength(1, "select at least one scope"),
  v.transform((scopes): ApiKeyScope[] => [...new Set(scopes)]),
);

export const keyIpAllowlist = v.optional(IpAllowlistSchema);

export const CreateApiKeySchema = v.object({
  name,
  scopes: v.optional(apiKeyScopes),
  expiresAt: v.optional(v.nullable(futureTimestamp)),
  ipAllowlist: keyIpAllowlist,
});

export const RotateApiKeySchema = v.object({
  expireOldInHours: v.optional(
    v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(168)),
    0,
  ),
});

export const UpdateApiKeySchema = v.pipe(
  v.object({
    name: v.optional(name),
    ipAllowlist: keyIpAllowlist,
  }),
  v.check(
    (data) => data.name !== undefined || data.ipAllowlist !== undefined,
    "send a name or an ipAllowlist",
  ),
);

export const CreateWebhookSchema = v.object({
  url: webhookUrl,
  description: v.optional(
    v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(255))),
  ),
  events: eventList,
});

export const UpdateWebhookSchema = v.partial(
  v.object({
    url: webhookUrl,
    description: v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(255))),
    events: eventList,
    status: v.picklist(["ENABLED", "DISABLED"]),
  }),
);

export type CreateApiKeyInput = v.InferOutput<typeof CreateApiKeySchema>;
export type UpdateApiKeyInput = v.InferOutput<typeof UpdateApiKeySchema>;
export type CreateWebhookInput = v.InferOutput<typeof CreateWebhookSchema>;
export type UpdateWebhookInput = v.InferOutput<typeof UpdateWebhookSchema>;
