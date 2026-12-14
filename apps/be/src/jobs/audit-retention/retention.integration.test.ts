import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.INTEGRATION_DATABASE_URL;

type Db = typeof import("@4mica/db");
type Repository = typeof import("./repository");

describe.skipIf(!url)("audit retention on real Postgres", () => {
  let db: Db["prisma"];
  let repo: Repository;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = (await import("@4mica/db")).prisma;
    repo = await import("./repository");
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  it("keeps the departures and SCIM lifecycle rows that membership decisions read", async () => {
    const org = await db.organization.create({ data: { name: "it" } });
    const old = new Date("2025-01-01T00:00:00Z");
    for (const action of [
      "member.removed",
      "member.left",
      "member.deprovisioned",
      "scim.user.deactivated",
      "member.role_changed",
      "api_key.created",
    ]) {
      await db.auditLog.create({
        data: {
          organizationId: org.id,
          action,
          targetType: "user",
          targetId: "u1",
          createdAt: old,
        },
      });
    }

    const purged = await repo.purgeExpiredAuditLogs(
      { organizationId: org.id, auditRetentionDays: 30 },
      new Date(),
    );

    const left = await db.auditLog.findMany({
      where: { organizationId: org.id },
      select: { action: true },
    });
    expect(purged).toBe(2);
    expect(left.map((row) => row.action).sort()).toEqual([
      "audit.retention_purged",
      "member.deprovisioned",
      "member.left",
      "member.removed",
      "scim.user.deactivated",
    ]);
  });
});
