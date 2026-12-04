import type { AuthIdentity } from "@4mica/auth";
import { prisma } from "@4mica/db";

const USER_FIELDS = {
  id: true,
  clerkUserId: true,
  email: true,
  name: true,
  avatarUrl: true,
  banned: true,
  locked: true,
  deletedAt: true,
} as const;

export type UserRow = {
  id: string;
  clerkUserId: string;
  email: string | null;
  name: string | null;
  avatarUrl: string | null;
  banned: boolean;
  locked: boolean;
  deletedAt: Date | null;
};

export interface UpsertOptions {
  withEmail: boolean;
  username: string;
}

const profileGaps = (
  identity: AuthIdentity,
  existing: UserRow | null,
  withEmail: boolean,
) => ({
  ...(withEmail && identity.email !== null && existing?.email === null
    ? { email: identity.email }
    : {}),
  ...(identity.name !== null && existing !== null && !existing.name
    ? { name: identity.name }
    : {}),
  ...(identity.avatarUrl !== null && existing?.avatarUrl === null
    ? { avatarUrl: identity.avatarUrl }
    : {}),
});

export const findUserByClerkId = (clerkUserId: string) =>
  prisma.user.findUnique({
    where: { clerkUserId },
    select: USER_FIELDS,
  });

export const upsertUser = (
  identity: AuthIdentity,
  existing: UserRow | null,
  { withEmail, username }: UpsertOptions,
): Promise<UserRow> =>
  prisma.user.upsert({
    where: { clerkUserId: identity.clerkUserId },
    create: {
      clerkUserId: identity.clerkUserId,
      username,
      ...(withEmail && identity.email !== null
        ? { email: identity.email }
        : {}),
      ...(identity.name !== null ? { name: identity.name } : {}),
      ...(identity.avatarUrl !== null ? { avatarUrl: identity.avatarUrl } : {}),
    },
    update: {
      ...profileGaps(identity, existing, withEmail),
      lastSeenAt: new Date(),
      lastLogin: new Date(),
    },
    select: USER_FIELDS,
  });

export const findApiKeyByHash = (hashedKey: string) =>
  prisma.apiKey.findUnique({
    where: { hashedKey },
    select: {
      id: true,
      ownerId: true,
      environment: true,
      listingId: true,
      agentId: true,
      revokedAt: true,
      expiresAt: true,
      owner: { select: { banned: true, locked: true, deletedAt: true } },
      listing: { select: { deletedAt: true } },
      agent: { select: { deletedAt: true } },
    },
  });

export const touchApiKey = (id: string) =>
  prisma.apiKey.update({ where: { id }, data: { lastUsedAt: new Date() } });

export const findCliSessionByHash = (hashedToken: string) =>
  prisma.cliSession.findUnique({
    where: { hashedToken },
    select: {
      id: true,
      kind: true,
      name: true,
      scopes: true,
      revokedAt: true,
      expiresAt: true,
      lastUsedAt: true,
      createdAt: true,
      user: { select: USER_FIELDS },
    },
  });

export const CLI_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export const touchCliSession = async (
  id: string,
  lastUsedAt: Date | null,
): Promise<void> => {
  const now = Date.now();
  if (lastUsedAt && now - lastUsedAt.getTime() < CLI_TOUCH_INTERVAL_MS) {
    return;
  }

  await prisma.cliSession.updateMany({
    where: {
      id,
      OR: [
        { lastUsedAt: null },
        { lastUsedAt: { lt: new Date(now - CLI_TOUCH_INTERVAL_MS) } },
      ],
    },
    data: { lastUsedAt: new Date(now) },
  });
};
