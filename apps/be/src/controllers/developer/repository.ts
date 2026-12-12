import { type ApiKeyScope, type Prisma, prisma } from "@4mica/db";
import { type ResourceScope, scopeData, scopeWhere } from "@utils/scope";
import { generateApiKey, generateWebhookSecret } from "@utils/secrets";
import {
  type CreateApiKeyInput,
  type CreateWebhookInput,
  DEFAULT_API_KEY_SCOPES,
  type UpdateApiKeyInput,
  type UpdateWebhookInput,
} from "./schema";

type Db = Prisma.TransactionClient;

export const API_KEY_SELECT = {
  id: true,
  name: true,
  prefix: true,
  last4: true,
  scopes: true,
  ipAllowlist: true,
  lastUsedAt: true,
  expiresAt: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
  environment: { select: { kind: true } },
} satisfies Prisma.ApiKeySelect;

type RawApiKey = Prisma.ApiKeyGetPayload<{ select: typeof API_KEY_SELECT }>;

export type ApiKeyRow = Omit<RawApiKey, "environment"> & {
  environment: RawApiKey["environment"]["kind"];
};

export const toApiKey = ({ environment, ...rest }: RawApiKey): ApiKeyRow => ({
  ...rest,
  environment: environment.kind,
});

export const findApiKey = async (
  id: string,
  db: Db = prisma,
): Promise<ApiKeyRow | null> => {
  const row = await db.apiKey.findUnique({
    where: { id },
    select: API_KEY_SELECT,
  });
  return row ? toApiKey(row) : null;
};

export const scopesOrAll = (scopes: ApiKeyScope[] | undefined) =>
  scopes ?? [...DEFAULT_API_KEY_SCOPES];

export const WEBHOOK_SELECT = {
  id: true,
  url: true,
  description: true,
  events: true,
  status: true,
  secretPrefix: true,
  lastDeliveryAt: true,
  lastDeliveryStatus: true,
  failureCount: true,
  createdAt: true,
  updatedAt: true,
} as const;

const ACCOUNT_KEY = {
  listingId: null,
  agentId: null,
} as const;

export const listApiKeys = async (scope: ResourceScope) => {
  const rows = await prisma.apiKey.findMany({
    where: { ...scopeWhere(scope), ...ACCOUNT_KEY },
    orderBy: { createdAt: "desc" },
    select: API_KEY_SELECT,
  });
  return rows.map(toApiKey);
};

export const createApiKey = async (
  scope: ResourceScope,
  userId: string,
  data: CreateApiKeyInput,
  db: Db = prisma,
) => {
  const secret = generateApiKey(scope.environment);

  const row = await db.apiKey.create({
    data: {
      ...scopeData(scope),
      createdById: userId,
      name: data.name,
      scopes: scopesOrAll(data.scopes),
      prefix: secret.prefix,
      last4: secret.last4,
      hashedKey: secret.hash,
      expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
      ipAllowlist: data.ipAllowlist ?? [],
    },
    select: API_KEY_SELECT,
  });

  return { apiKey: toApiKey(row), plaintext: secret.plaintext };
};

export const updateApiKey = async (
  scope: ResourceScope,
  id: string,
  data: UpdateApiKeyInput,
  db: Db = prisma,
) => {
  const { count } = await db.apiKey.updateMany({
    where: { id, ...scopeWhere(scope), ...ACCOUNT_KEY },
    data,
  });

  return count > 0 ? findApiKey(id, db) : null;
};

export const revokeApiKey = async (
  scope: ResourceScope,
  id: string,
  db: Db = prisma,
) => {
  const { count } = await db.apiKey.updateMany({
    where: { id, ...scopeWhere(scope), ...ACCOUNT_KEY, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  return count > 0 ? findApiKey(id, db) : null;
};

const HOUR_MS = 60 * 60 * 1000;

export const rotateApiKey = async (
  scope: ResourceScope,
  userId: string,
  id: string,
  expireOldInHours: number,
  db: Db = prisma,
) => {
  const now = new Date();
  const old = await db.apiKey.findFirst({
    where: {
      id,
      ...scopeWhere(scope),
      ...ACCOUNT_KEY,
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    select: { name: true, scopes: true, expiresAt: true, ipAllowlist: true },
  });
  if (!old) {
    return null;
  }

  const graceEnds = new Date(now.getTime() + expireOldInHours * HOUR_MS);
  const { count } = await db.apiKey.updateMany({
    where: { id, revokedAt: null },
    data:
      expireOldInHours === 0
        ? { revokedAt: now }
        : {
            expiresAt:
              old.expiresAt && old.expiresAt < graceEnds
                ? old.expiresAt
                : graceEnds,
          },
  });
  if (count === 0) {
    return null;
  }

  return createApiKey(
    scope,
    userId,
    {
      name: old.name,
      scopes: old.scopes,
      expiresAt: old.expiresAt?.toISOString() ?? null,
      ipAllowlist: old.ipAllowlist,
    },
    db,
  );
};

export const deleteApiKey = async (
  scope: ResourceScope,
  id: string,
  db: Db = prisma,
) => {
  const { count } = await db.apiKey.deleteMany({
    where: { id, ...scopeWhere(scope), ...ACCOUNT_KEY },
  });
  return count > 0;
};

export const listWebhooks = (scope: ResourceScope) =>
  prisma.webhook.findMany({
    where: scopeWhere(scope),
    orderBy: { createdAt: "desc" },
    select: WEBHOOK_SELECT,
  });

export const createWebhook = async (
  scope: ResourceScope,
  userId: string,
  data: CreateWebhookInput,
  db: Db = prisma,
) => {
  const secret = generateWebhookSecret();

  const webhook = await db.webhook.create({
    data: {
      ...scopeData(scope),
      createdById: userId,
      url: data.url,
      description: data.description ?? null,
      events: data.events,
      secretHash: secret.hash,
      secretPrefix: secret.prefix,
    },
    select: WEBHOOK_SELECT,
  });

  return { webhook, plaintext: secret.plaintext };
};

export const updateWebhook = async (
  scope: ResourceScope,
  id: string,
  data: UpdateWebhookInput,
  db: Db = prisma,
) => {
  const { count } = await db.webhook.updateMany({
    where: { id, ...scopeWhere(scope) },
    data,
  });

  if (count === 0) {
    return null;
  }

  return db.webhook.findUnique({ where: { id }, select: WEBHOOK_SELECT });
};

export const rotateWebhookSecret = async (
  scope: ResourceScope,
  id: string,
  db: Db = prisma,
) => {
  const secret = generateWebhookSecret();

  const { count } = await db.webhook.updateMany({
    where: { id, ...scopeWhere(scope) },
    data: { secretHash: secret.hash, secretPrefix: secret.prefix },
  });

  if (count === 0) {
    return null;
  }

  const webhook = await db.webhook.findUnique({
    where: { id },
    select: WEBHOOK_SELECT,
  });

  return webhook ? { webhook, plaintext: secret.plaintext } : null;
};

export const deleteWebhook = async (
  scope: ResourceScope,
  id: string,
  db: Db = prisma,
) => {
  const { count } = await db.webhook.deleteMany({
    where: { id, ...scopeWhere(scope) },
  });
  return count > 0;
};
