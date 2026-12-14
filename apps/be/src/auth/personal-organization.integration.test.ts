import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.INTEGRATION_DATABASE_URL;

type Db = typeof import("@4mica/db");
type Repository = typeof import("./repository");

describe.skipIf(!url)("personal organization creation on real Postgres", () => {
  let db: Db["prisma"];
  let repo: Repository;
  const users: string[] = [];
  const orgs: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = (await import("@4mica/db")).prisma;
    repo = await import("./repository");
  });

  afterAll(async () => {
    if (!db) {
      return;
    }
    const owned = await db.membership.findMany({
      where: { userId: { in: users } },
      select: { organizationId: true },
    });
    const ids = [...orgs, ...owned.map((row) => row.organizationId)];
    await db.membership.deleteMany({ where: { organizationId: { in: ids } } });
    await db.environment.deleteMany({ where: { organizationId: { in: ids } } });
    await db.organization.deleteMany({ where: { id: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  });

  const seedUser = async (username: string) => {
    const user = await db.user.create({
      data: { clerkUserId: `user_${randomBytes(8).toString("hex")}`, username },
    });
    users.push(user.id);
    return user.id;
  };

  const personalOrgs = (userId: string) =>
    db.organization.findMany({
      where: { personal: true, memberships: { some: { userId } } },
      select: {
        id: true,
        handle: true,
        memberships: { select: { userId: true, role: true } },
        environments: { select: { kind: true } },
      },
    });

  it("creates exactly one personal organization under twenty concurrent requests", async () => {
    const username = `u${randomBytes(6).toString("hex")}`;
    const userId = await seedUser(username);

    const tenants = await Promise.all(
      Array.from({ length: 20 }, () => repo.ensurePersonalOrganization(userId)),
    );

    const created = await personalOrgs(userId);
    expect(created).toHaveLength(1);
    const [org] = created;
    expect(org.handle).toBe(username);
    expect(org.memberships).toEqual([{ userId, role: "OWNER" }]);
    expect(org.environments.map((env) => env.kind).sort()).toEqual([
      "PRODUCTION",
      "SANDBOX",
    ]);
    expect(new Set(tenants.map((tenant) => tenant?.orgId))).toEqual(
      new Set([org.id]),
    );
  });

  it("falls back to no handle when another organization holds the username", async () => {
    const username = `u${randomBytes(6).toString("hex")}`;
    const team = await db.organization.create({
      data: { handle: username, name: "team" },
    });
    orgs.push(team.id);
    const userId = await seedUser(username);

    const tenants = await Promise.all(
      Array.from({ length: 5 }, () => repo.ensurePersonalOrganization(userId)),
    );

    const created = await personalOrgs(userId);
    expect(created).toHaveLength(1);
    expect(created[0].handle).toBeNull();
    expect(new Set(tenants.map((tenant) => tenant?.orgId)).size).toBe(1);
  });

  it("returns the existing personal organization without creating another", async () => {
    const username = `u${randomBytes(6).toString("hex")}`;
    const userId = await seedUser(username);
    const first = await repo.ensurePersonalOrganization(userId);

    const again = await repo.ensurePersonalOrganization(userId);

    expect(again?.orgId).toBe(first?.orgId);
    expect(await personalOrgs(userId)).toHaveLength(1);
  });
});
