import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inLegacySchema } from "@/test-support/legacy-schema";

const url = process.env.INTEGRATION_DATABASE_URL;

const USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const RECIPIENT = "0x6c5cc69e4c4863dbc3439ab2673806ea7715ebd5";

type Db = typeof import("@4mica/db");
type Decide = typeof import("./decide");
type Policies = typeof import("@controllers/spending-policies/repository");

const at = (iso: string) => new Date(iso);

describe.skipIf(!url)("accounting periods on real Postgres", () => {
  let db: Db["prisma"];
  let decide: Decide;
  let policies: Policies;
  const orgs: string[] = [];
  const users: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    db = (await import("@4mica/db")).prisma;
    decide = await import("./decide");
    policies = await import("@controllers/spending-policies/repository");
  });

  afterAll(async () => {
    if (!db) {
      return;
    }
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('fourmica.audit_retention', 'on', true)`;
      await tx.auditLog.deleteMany({ where: { organizationId: { in: orgs } } });
      await tx.payment.deleteMany({ where: { organizationId: { in: orgs } } });
      await tx.organization.deleteMany({ where: { id: { in: orgs } } });
      await tx.user.deleteMany({ where: { id: { in: users } } });
    });
    await db.$disconnect();
  });

  const seed = async (limits: {
    dailyLimit?: string;
    monthlyLimit?: string;
    approvalThreshold?: string;
  }) => {
    const PAYER = `0x${randomUUID().replaceAll("-", "").padEnd(40, "0")}`;
    const org = await db.organization.create({ data: { name: "periods" } });
    const seller = await db.organization.create({
      data: { name: "periods-seller" },
    });
    orgs.push(org.id, seller.id);
    const project = await db.project.create({
      data: { organizationId: org.id, slug: "default", name: "Default" },
    });
    const environment = await db.environment.create({
      data: { projectId: project.id, kind: "SANDBOX" },
    });
    await db.wallet.create({
      data: {
        organizationId: org.id,
        label: "payer",
        address: PAYER,
        network: "BASE_SEPOLIA",
        role: "PAYER",
        verifiedAt: new Date(),
        verifiedChainId: 84532,
      },
    });
    await db.spendingPolicy.create({
      data: {
        organizationId: org.id,
        name: "Caps",
        scope: "ORGANIZATION",
        mode: "ENFORCE",
        network: "BASE_SEPOLIA",
        assetAddress: USDC,
        alertThresholds: [],
        ...limits,
      },
    });
    const key = await db.apiKey.create({
      data: {
        organizationId: org.id,
        projectId: project.id,
        environmentId: environment.id,
        name: "key",
        prefix: "4mica_sk_test",
        last4: "0000",
        hashedKey: randomUUID(),
        scopes: ["SPEND_AUTHORIZE"],
      },
    });
    const owner = {
      orgId: org.id,
      projectId: project.id,
      environment: "SANDBOX" as const,
      keyId: key.id,
      serviceAccountId: null,
      agentId: null,
    };

    const authorize = async (
      amount: string,
      now: Date,
      reqId: string | null = null,
    ) => {
      const outcome = await decide.authorizeSpend(
        {
          orgId: org.id,
          projectId: project.id,
          environment: "SANDBOX",
          apiKeyId: key.id,
          apiKeyPrefix: key.prefix,
          serviceAccountId: null,
          agentId: null,
          agentName: null,
          network: "BASE_SEPOLIA",
          assetAddress: USDC,
          amount,
          payerAddress: PAYER,
          recipientAddress: RECIPIENT,
          reqId,
        },
        now,
      );
      if (outcome.kind !== "ok") {
        throw new Error(outcome.kind);
      }
      return outcome.row;
    };

    const report = async (amount: string, reqId: string, createdAt: Date) => {
      const payment = await db.payment.create({
        data: {
          organizationId: seller.id,
          payerAddress: PAYER,
          recipientAddress: RECIPIENT,
          network: "BASE_SEPOLIA",
          assetAddress: USDC,
          amount,
          reqId,
          status: "SETTLED",
          createdAt,
        },
      });
      await decide.reconcileReportedPayment(
        { ...payment, amount, assetAddress: USDC },
        null,
        createdAt,
      );
    };

    const usage = async (now: Date) => {
      const { rows } = await policies.listPolicies(
        org.id,
        {},
        { page: 1, limit: 20 },
      );
      const found = (await policies.usageForPolicies(org.id, rows, now)).get(
        rows[0]?.id as string,
      );
      return { day: found?.spentToday, month: found?.spentThisMonth };
    };

    const approve = async (id: string, now: Date) => {
      const user = await db.user.create({
        data: { clerkUserId: `user_${randomUUID()}`, name: "Approver" },
      });
      users.push(user.id);
      await db.$transaction(async (tx) => {
        const row = await tx.spendAuthorization.findUniqueOrThrow({
          where: { id },
          select: { approvalRequestId: true },
        });
        const approvalId = row.approvalRequestId as string;
        await tx.approvalDecision.create({
          data: {
            approvalRequestId: approvalId,
            userId: user.id,
            vote: "APPROVE",
          },
        });
        await tx.approvalRequest.update({
          where: { id: approvalId },
          data: { status: "APPROVED", decidedAt: now },
        });
      });
      return decide.refreshAuthorization(owner, id, now);
    };

    return { owner, authorize, report, usage, approve };
  };

  it("closes a day at 23:59:59.999 UTC and opens the next at 00:00", async () => {
    const subject = await seed({ dailyLimit: "10" });
    expect(
      (await subject.authorize("10", at("2026-12-14T23:59:59.000Z"))).status,
    ).toBe("RESERVED");
    expect(
      (await subject.authorize("1", at("2026-12-14T23:59:59.999Z"))).status,
    ).toBe("DENIED");
    expect(
      (await subject.authorize("10", at("2026-12-15T00:00:00.000Z"))).status,
    ).toBe("RESERVED");
    expect(await subject.usage(at("2026-12-15T00:00:00.000Z"))).toEqual({
      day: "10",
      month: "20",
    });
  });

  it("starts a new month and a new year with nothing carried over", async () => {
    const subject = await seed({ monthlyLimit: "25" });
    const first = await subject.authorize("20", at("2026-11-30T23:59:59.999Z"));
    await decide.consumeAuthorization(
      subject.owner,
      first.id,
      null,
      at("2026-11-30T23:59:59.999Z"),
    );
    expect(
      (await subject.authorize("20", at("2026-12-01T00:00:00.000Z"))).status,
    ).toBe("RESERVED");

    const last = await subject.authorize("25", at("2026-12-31T23:59:59.999Z"));
    await decide.consumeAuthorization(
      subject.owner,
      last.id,
      null,
      at("2026-12-31T23:59:59.999Z"),
    );
    expect(
      (await subject.authorize("1", at("2026-12-31T23:59:59.999Z"))).status,
    ).toBe("DENIED");
    expect(
      (await subject.authorize("25", at("2027-01-01T00:00:00.000Z"))).status,
    ).toBe("RESERVED");
    expect(await subject.usage(at("2027-01-01T00:00:00.000Z"))).toEqual({
      day: "25",
      month: "25",
    });
  });

  it("treats a leap day as its own day of February", async () => {
    const subject = await seed({ dailyLimit: "10", monthlyLimit: "15" });
    const leap = await subject.authorize("10", at("2028-02-29T12:00:00.000Z"));
    await decide.consumeAuthorization(
      subject.owner,
      leap.id,
      null,
      at("2028-02-29T12:00:00.000Z"),
    );
    expect(
      (await subject.authorize("1", at("2028-02-29T23:59:59.999Z"))).status,
    ).toBe("DENIED");
    expect(await subject.usage(at("2028-02-29T23:59:59.999Z"))).toEqual({
      day: "10",
      month: "10",
    });
    expect(
      (await subject.authorize("10", at("2028-03-01T00:00:00.000Z"))).status,
    ).toBe("RESERVED");
    expect(await subject.usage(at("2028-03-01T00:00:00.000Z"))).toEqual({
      day: "10",
      month: "10",
    });
  });

  it("commits an approval pending across midnight to the day it is approved", async () => {
    const subject = await seed({ dailyLimit: "10", approvalThreshold: "5" });
    const held = await subject.authorize("8", at("2026-12-14T22:00:00.000Z"));
    expect(held.status).toBe("PENDING_APPROVAL");
    expect(await subject.usage(at("2026-12-14T23:00:00.000Z"))).toEqual({
      day: "8",
      month: "8",
    });

    const reserved = await subject.approve(
      held.id,
      at("2026-12-15T09:00:00.000Z"),
    );
    expect(reserved).toMatchObject({
      status: "RESERVED",
      committedAt: at("2026-12-15T09:00:00.000Z"),
    });
    expect(await subject.usage(at("2026-12-15T09:00:00.000Z"))).toEqual({
      day: "8",
      month: "8",
    });
    expect(
      (await subject.authorize("3", at("2026-12-15T09:01:00.000Z"))).status,
    ).toBe("DENIED");
  });

  it("keeps a late settlement in the period its authorization was granted", async () => {
    const subject = await seed({ dailyLimit: "10" });
    const row = await subject.authorize(
      "10",
      at("2026-12-14T23:59:00.000Z"),
      "0xlate",
    );
    await decide.consumeAuthorization(
      subject.owner,
      row.id,
      "0xlate",
      at("2026-12-14T23:59:30.000Z"),
    );
    await subject.report("6", "0xlate", at("2026-12-15T00:30:00.000Z"));

    expect(await subject.usage(at("2026-12-14T23:59:59.999Z"))).toEqual({
      day: "6",
      month: "6",
    });
    expect(await subject.usage(at("2026-12-15T00:30:00.000Z"))).toEqual({
      day: "0",
      month: "6",
    });
  });

  it("counts a live reservation only in its own period, until it expires", async () => {
    const subject = await seed({ dailyLimit: "10", monthlyLimit: "100" });
    await subject.authorize("10", at("2026-12-14T23:55:00.000Z"));
    expect(await subject.usage(at("2026-12-15T00:01:00.000Z"))).toEqual({
      day: "0",
      month: "10",
    });
    expect(await subject.usage(at("2026-12-15T00:06:00.000Z"))).toEqual({
      day: "0",
      month: "0",
    });
  });

  it("counts an unmatched payment in the period it was reported", async () => {
    const subject = await seed({ dailyLimit: "10" });
    await subject.report("3", "0xrogue", at("2026-12-14T23:59:59.999Z"));
    expect(await subject.usage(at("2026-12-14T23:59:59.999Z"))).toEqual({
      day: "3",
      month: "3",
    });
    expect(await subject.usage(at("2026-12-15T00:00:00.000Z"))).toEqual({
      day: "0",
      month: "3",
    });
  });

  it("backfills the commitment period of existing rows from their creation", async () => {
    await inLegacySchema(
      db,
      "20261203121000_record_spend_commitment_period",
      async (tx, migrate) => {
        await tx.$executeRawUnsafe(`
          INSERT INTO organizations (id, name, updated_at) VALUES ('org', 'legacy', now());
          INSERT INTO projects (id, organization_id, slug, name, updated_at)
               VALUES ('project', 'org', 'default', 'Default', now());
          INSERT INTO spend_authorizations
                 (id, organization_id, project_id, environment, network, asset_address,
                  payer_address, recipient_address, amount, status, expires_at,
                  created_at, updated_at)
          SELECT s, 'org', 'project', 'SANDBOX', 'BASE_SEPOLIA', '${USDC}',
                 '0x1111111111111111111111111111111111111111', '${RECIPIENT}', 1,
                 s::"SpendAuthorizationStatus", now(),
                 TIMESTAMP '2026-11-30 23:59:59.999', now()
            FROM unnest(ARRAY['RESERVED', 'CONSUMED', 'PENDING_APPROVAL', 'DENIED', 'RELEASED', 'EXPIRED']) AS s;
        `);
        await migrate();
        const rows = await tx.$queryRawUnsafe<
          { status: string; same: boolean }[]
        >(
          "SELECT status::text AS status, committed_at = created_at AS same FROM spend_authorizations ORDER BY 1",
        );
        expect(rows).toHaveLength(6);
        expect(rows.every((row) => row.same)).toBe(true);
        await expect(
          tx.$executeRawUnsafe(
            "UPDATE spend_authorizations SET committed_at = NULL WHERE id = 'RESERVED'",
          ),
        ).rejects.toThrow(/null value/);
      },
    );
  }, 300_000);
});
