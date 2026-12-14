import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.INTEGRATION_DATABASE_URL;

type Db = typeof import("@4mica/db");
type Repository = typeof import("./repository");

describe.skipIf(!url)("last-owner rule on real Postgres", () => {
  let db: Db["prisma"];
  let repo: Repository;
  const orgs: string[] = [];
  const users: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = (await import("@4mica/db")).prisma;
    repo = await import("./repository");
  });

  afterAll(async () => {
    if (!db) {
      return;
    }
    await db.membership.deleteMany({ where: { organizationId: { in: orgs } } });
    await db.organization.deleteMany({ where: { id: { in: orgs } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  });

  const seedOrg = async () => {
    const org = await db.organization.create({ data: { name: "it" } });
    orgs.push(org.id);
    const owner = async (suspendedAt: Date | null) => {
      const user = await db.user.create({
        data: { clerkUserId: `user_${randomBytes(8).toString("hex")}` },
      });
      users.push(user.id);
      await db.membership.create({
        data: {
          organizationId: org.id,
          userId: user.id,
          role: "OWNER",
          suspendedAt,
        },
      });
      return user.id;
    };
    return {
      orgId: org.id,
      active: await owner(null),
      suspended: await owner(new Date()),
    };
  };

  it("does not count a suspended owner when the last active owner leaves", async () => {
    const { orgId, active } = await seedOrg();

    expect(
      await repo.removeMember(orgId, "OWNER", active, {
        action: "member.left",
      }),
    ).toEqual({ ok: false, reason: "last_owner" });
  });

  it("does not count a suspended owner when the last active owner steps down", async () => {
    const { orgId, active } = await seedOrg();

    expect(
      await repo.changeMemberRole(orgId, "OWNER", active, "ADMIN", {}),
    ).toEqual({ ok: false, reason: "last_owner" });
  });

  it("refuses to hand ownership to a suspended member", async () => {
    const { orgId, active, suspended } = await seedOrg();

    expect(await repo.transferOwnership(orgId, active, suspended, {})).toEqual({
      ok: false,
      reason: "member_suspended",
    });
  });
});
