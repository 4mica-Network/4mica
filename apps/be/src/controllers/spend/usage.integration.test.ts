import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inLegacySchema } from "@/test-support/legacy-schema";

const url = process.env.INTEGRATION_DATABASE_URL;

const USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const RECIPIENT = "0x6c5cc69e4c4863dbc3439ab2673806ea7715ebd5";
const OTHER_RECIPIENT = "0x9999999999999999999999999999999999999999";

type Db = typeof import("@4mica/db");
type Decide = typeof import("./decide");
type Job = typeof import("@jobs/spend-usage/repository");
type Processor = typeof import("@jobs/spend-usage/processor");

const random = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

describe.skipIf(!url)(
  "usage counters against the ledger on real Postgres",
  () => {
    let db: Db["prisma"];
    let decide: Decide;
    let job: Job;
    let processor: Processor;
    const orgs: string[] = [];
    const users: string[] = [];

    beforeAll(async () => {
      process.env.DATABASE_URL = url;
      db = (await import("@4mica/db")).prisma;
      decide = await import("./decide");
      job = await import("@jobs/spend-usage/repository");
      processor = await import("@jobs/spend-usage/processor");
    });

    afterAll(async () => {
      if (!db) {
        return;
      }
      await db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('fourmica.audit_retention', 'on', true)`;
          await tx.auditLog.deleteMany({
            where: { organizationId: { in: orgs } },
          });
          await tx.payment.deleteMany({
            where: { organizationId: { in: orgs } },
          });
          await tx.organization.deleteMany({ where: { id: { in: orgs } } });
          await tx.user.deleteMany({ where: { id: { in: users } } });
        },
        { timeout: 60_000 },
      );
      await db.$disconnect();
    });

    const seed = async () => {
      const tag = randomUUID().replaceAll("-", "");
      const payer = `0x${tag.slice(0, 20).padEnd(40, "1")}`;
      const agentPayer = `0x${tag.slice(0, 20).padEnd(40, "2")}`;
      const org = await db.organization.create({ data: { name: "usage" } });
      const seller = await db.organization.create({ data: { name: "seller" } });
      orgs.push(org.id, seller.id);
      const user = await db.user.create({
        data: { clerkUserId: `user_${tag}`, name: "Approver" },
      });
      users.push(user.id);
      const principals = [];
      for (const slug of ["a", "b"]) {
        const project = await db.project.create({
          data: { organizationId: org.id, slug, name: slug },
        });
        const environment = await db.environment.create({
          data: { projectId: project.id, kind: "SANDBOX" },
        });
        const key = await db.apiKey.create({
          data: {
            organizationId: org.id,
            projectId: project.id,
            environmentId: environment.id,
            name: slug,
            prefix: "4mica_sk_test",
            last4: "0000",
            hashedKey: randomUUID(),
            scopes: ["SPEND_AUTHORIZE"],
          },
        });
        principals.push({ projectId: project.id, keyId: key.id });
      }
      const wallets = [];
      for (const address of [payer, agentPayer]) {
        wallets.push(
          await db.wallet.create({
            data: {
              organizationId: org.id,
              label: address,
              address,
              network: "BASE_SEPOLIA",
              role: "PAYER",
              verifiedAt: new Date(),
              verifiedChainId: 84532,
            },
          }),
        );
      }
      const first = principals[0] as { projectId: string; keyId: string };
      const environment = await db.environment.findFirstOrThrow({
        where: { projectId: first.projectId },
      });
      const agent = await db.agent.create({
        data: {
          name: "scout",
          organizationId: org.id,
          projectId: first.projectId,
          environmentId: environment.id,
          payerWalletId: (wallets[1] as { id: string }).id,
        },
      });
      await db.spendingPolicy.create({
        data: {
          organizationId: org.id,
          name: "Approve above 4",
          scope: "ORGANIZATION",
          network: "BASE_SEPOLIA",
          assetAddress: USDC,
          approvalThreshold: "4",
          dailyLimit: "1000000",
        },
      });
      return {
        orgId: org.id,
        sellerId: seller.id,
        userId: user.id,
        payer,
        agentPayer,
        agentId: agent.id,
        principals,
      };
    };

    const months = [
      new Date("2026-12-01T00:00:00.000Z"),
      new Date("2027-01-01T00:00:00.000Z"),
    ];

    const drift = async (orgId: string) => {
      const reports = [];
      for (const month of months) {
        for (const unit of await job.unitsForMonth(month, orgId)) {
          reports.push(await job.verifyUnit(unit, { repair: false }));
        }
      }
      return reports.flatMap((report) => [
        ...report.counters,
        ...(report.payments > 0 ? [{ payments: report.payments }] : []),
      ]);
    };

    const play = async (seedValue: number, steps: number) => {
      const next = random(seedValue);
      const pick = <T>(items: T[]): T =>
        items[Math.floor(next() * items.length)] as T;
      const subject = await seed();
      const reqIds = Array.from(
        { length: 12 },
        (_, index) => `0x${seedValue}r${index}`,
      );
      let clock = new Date("2026-12-31T20:00:00.000Z").getTime();
      const ids: string[] = [];

      for (let step = 0; step < steps; step++) {
        clock += Math.floor(next() * 40 * 60_000);
        const now = new Date(clock);
        const action = next();
        const principal = pick(subject.principals);
        const owner = {
          orgId: subject.orgId,
          projectId: principal.projectId,
          environment: "SANDBOX" as const,
          keyId: principal.keyId,
          serviceAccountId: null,
          agentId: null,
        };
        if (action < 0.35) {
          const viaAgent = next() < 0.3;
          const outcome = await decide.authorizeSpend(
            {
              orgId: subject.orgId,
              projectId: (subject.principals[0] as { projectId: string })
                .projectId,
              environment: "SANDBOX",
              apiKeyId: principal.keyId,
              apiKeyPrefix: "4mica_sk_test",
              serviceAccountId: null,
              agentId: viaAgent ? subject.agentId : null,
              agentName: null,
              network: "BASE_SEPOLIA",
              assetAddress: USDC,
              amount: String(1 + Math.floor(next() * 6)),
              payerAddress: viaAgent ? subject.agentPayer : subject.payer,
              recipientAddress: RECIPIENT,
              reqId: next() < 0.8 ? pick(reqIds) : null,
            },
            now,
          );
          if (outcome.kind === "ok") {
            ids.push(outcome.row.id);
          }
        } else if (action < 0.5 && ids.length > 0) {
          const id = pick(ids);
          const row = await db.spendAuthorization.findUniqueOrThrow({
            where: { id },
          });
          await decide.consumeAuthorization(
            {
              ...owner,
              projectId: row.projectId,
              keyId: row.issuedByKeyId as string,
            },
            id,
            row.reqId ?? (next() < 0.5 ? pick(reqIds) : null),
            now,
          );
        } else if (action < 0.58 && ids.length > 0) {
          const id = pick(ids);
          const row = await db.spendAuthorization.findUniqueOrThrow({
            where: { id },
          });
          await decide.releaseAuthorization(
            {
              ...owner,
              projectId: row.projectId,
              keyId: row.issuedByKeyId as string,
            },
            id,
            now,
          );
        } else if (action < 0.68 && ids.length > 0) {
          const row = await db.spendAuthorization.findUniqueOrThrow({
            where: { id: pick(ids) },
          });
          if (row.status === "PENDING_APPROVAL" && row.approvalRequestId) {
            const approve = next() < 0.7;
            await db.$transaction(async (tx) => {
              if (approve) {
                await tx.approvalDecision.create({
                  data: {
                    approvalRequestId: row.approvalRequestId as string,
                    userId: subject.userId,
                    vote: "APPROVE",
                  },
                });
              }
              await tx.approvalRequest.update({
                where: { id: row.approvalRequestId as string },
                data: { status: approve ? "APPROVED" : "REJECTED" },
              });
              const fresh = await tx.spendAuthorization.findUniqueOrThrow({
                where: { id: row.id },
                include: { approvalRequest: true },
              });
              await decide.resolvePendingAuthorization(
                tx,
                fresh as never,
                approve ? "APPROVED" : "REJECTED",
                now,
              );
            });
          }
        } else if (action < 0.9) {
          const rogue = next() < 0.25;
          const payment = await db.payment
            .create({
              data: {
                organizationId: subject.sellerId,
                payerAddress: next() < 0.8 ? subject.payer : subject.agentPayer,
                recipientAddress: next() < 0.85 ? RECIPIENT : OTHER_RECIPIENT,
                network: "BASE_SEPOLIA",
                assetAddress: USDC,
                amount: String(1 + Math.floor(next() * 6)),
                reqId: rogue ? `0x${randomUUID()}` : pick(reqIds),
                status: next() < 0.9 ? "SETTLED" : "PENDING",
                createdAt: now,
              },
            })
            .catch(() => null);
          if (payment) {
            await decide.reconcileReportedPayment(
              { ...payment, amount: payment.amount.toFixed() },
              null,
              now,
            );
          }
        } else {
          const pending = await db.payment.findFirst({
            where: { organizationId: subject.sellerId, status: "PENDING" },
          });
          if (pending) {
            const updated = await db.payment.update({
              where: { id: pending.id },
              data: {
                status: next() < 0.5 ? "FAILED" : "SETTLED",
                reconciliationState: "PENDING",
              },
            });
            await decide.reconcileReportedPayment(
              { ...updated, amount: updated.amount.toFixed() },
              null,
              now,
            );
          } else if (ids.length > 0) {
            const row = await db.spendAuthorization.findUniqueOrThrow({
              where: { id: pick(ids) },
            });
            await decide.refreshAuthorization(
              {
                ...owner,
                projectId: row.projectId,
                keyId: row.issuedByKeyId as string,
              },
              row.id,
              new Date(row.expiresAt.getTime() + 1),
            );
          }
        }
      }
      return subject;
    };

    for (const seedValue of [1, 7, 42]) {
      it(`keeps counters equal to the ledger through a random sequence (seed ${seedValue})`, async () => {
        const subject = await play(seedValue, 160);
        expect(
          await db.spendAuthorization.count({
            where: { organizationId: subject.orgId },
          }),
        ).toBeGreaterThan(20);
        expect(
          await db.spendAuthorization.count({
            where: { organizationId: subject.orgId, status: "CONSUMED" },
          }),
        ).toBeGreaterThan(0);
        expect(
          await db.spendUsagePayment.count({
            where: { organizationId: subject.orgId },
          }),
        ).toBeGreaterThan(0);
        expect(
          await db.spendUsageCounter.count({
            where: {
              organizationId: subject.orgId,
              period: "MONTH",
              periodStart: { in: months },
            },
          }),
        ).toBeGreaterThan(4);
        expect(await drift(subject.orgId)).toEqual([]);
      }, 300_000);
    }

    it("reports and repairs drift, auditing the repair", async () => {
      const subject = await play(99, 60);
      expect(await drift(subject.orgId)).toEqual([]);
      const victim = await db.spendUsageCounter.findFirstOrThrow({
        where: { organizationId: subject.orgId, scope: "ORGANIZATION" },
      });
      await db.spendUsageCounter.update({
        where: {
          organizationId_scope_scopeId_network_assetKey_period_periodStart: {
            organizationId: victim.organizationId,
            scope: victim.scope,
            scopeId: victim.scopeId,
            network: victim.network,
            assetKey: victim.assetKey,
            period: victim.period,
            periodStart: victim.periodStart,
          },
        },
        data: { amount: { increment: "13" } },
      });
      await db.spendUsagePayment.deleteMany({
        where: { organizationId: subject.orgId },
      });

      const logged: unknown[] = [];
      const logger = {
        info: () => {},
        warn: (_message: string, meta?: unknown) => logged.push(meta),
        error: () => {},
      };
      const report = await processor.runSpendUsageVerification({
        logger,
        orgId: subject.orgId,
        months,
        repair: false,
      });
      expect(report.drifted).toBeGreaterThan(0);
      expect(await drift(subject.orgId)).not.toEqual([]);

      const repaired = await processor.runSpendUsageVerification({
        logger,
        orgId: subject.orgId,
        months,
      });
      expect(repaired.drifted).toBeGreaterThan(0);
      expect(await drift(subject.orgId)).toEqual([]);
      expect(
        await db.auditLog.count({
          where: {
            organizationId: subject.orgId,
            action: "spend.usage_repaired",
          },
        }),
      ).toBeGreaterThan(0);
      expect(logged).toContainEqual(
        expect.objectContaining({ metric: "spend_usage_drift" }),
      );
    }, 300_000);

    it("backfills counters and counted payments from the existing ledger", async () => {
      await inLegacySchema(
        db,
        "20261203122000_count_spend_usage",
        async (tx, migrate) => {
          const payer = "0x1111111111111111111111111111111111111111";
          await tx.$executeRawUnsafe(`
          INSERT INTO organizations (id, name, updated_at)
               VALUES ('org', 'legacy', now()), ('seller', 's', now()), ('seller2', 's', now());
          INSERT INTO projects (id, organization_id, slug, name, updated_at)
               VALUES ('project', 'org', 'default', 'Default', now());
          INSERT INTO wallets (id, organization_id, label, address, network, role, verified_at, verified_chain_id, updated_at)
               VALUES ('w', 'org', 'payer', '${payer}', 'BASE_SEPOLIA', 'PAYER', now(), 84532, now());
          INSERT INTO spend_authorizations
                 (id, organization_id, project_id, environment, network, asset_address,
                  payer_address, recipient_address, amount, req_id, status,
                  issued_by_key_id, expires_at, committed_at, updated_at)
          VALUES ('consumed', 'org', 'project', 'SANDBOX', 'BASE_SEPOLIA', '${USDC}',
                  '${payer}', '${RECIPIENT}', 3, 'r1', 'CONSUMED', 'key',
                  now(), TIMESTAMP '2026-12-31 23:59:59.999', now()),
                 ('reserved', 'org', 'project', 'SANDBOX', 'BASE_SEPOLIA', '${USDC}',
                  '${payer}', '${RECIPIENT}', 2, NULL, 'RESERVED', 'key',
                  now(), TIMESTAMP '2027-01-01 00:00:00', now()),
                 ('denied', 'org', 'project', 'SANDBOX', 'BASE_SEPOLIA', '${USDC}',
                  '${payer}', '${RECIPIENT}', 9, NULL, 'DENIED', 'key',
                  now(), TIMESTAMP '2027-01-01 00:00:00', now());
          INSERT INTO payments
                 (id, organization_id, payer_address, recipient_address, network,
                  asset_address, amount, req_id, status, created_at, updated_at)
          VALUES ('p1', 'seller', '${payer}', '${RECIPIENT}', 'BASE_SEPOLIA', '${USDC}', 3, 'r1', 'SETTLED',
                  TIMESTAMP '2027-01-01 00:10:00', now()),
                 ('p2', 'seller', '${payer}', '${RECIPIENT}', 'BASE_SEPOLIA', '${USDC}', 4, 'r2', 'SETTLED',
                  TIMESTAMP '2027-01-02 10:00:00', now()),
                 ('p2-again', 'seller2', '${payer}', '${RECIPIENT}', 'BASE_SEPOLIA', '${USDC}', 5, 'r2', 'SETTLED',
                  TIMESTAMP '2027-01-02 11:00:00', now()),
                 ('p3', 'seller', '${payer}', '${RECIPIENT}', 'BASE_SEPOLIA', '${USDC}', 5, 'r3', 'FAILED',
                  TIMESTAMP '2027-01-02 12:00:00', now());
        `);
          await migrate();
          const counters = await tx.$queryRawUnsafe<
            { key: string; amount: string; reserved: string }[]
          >(
            `SELECT scope || ':' || period || ':' || to_char(period_start, 'YYYY-MM-DD') AS key,
                  amount::float8::text AS amount, reserved::float8::text AS reserved
             FROM spend_usage_counters
            WHERE scope IN ('ORGANIZATION', 'PAYER', 'API_KEY') ORDER BY 1`,
          );
          expect(
            Object.fromEntries(
              counters.map((row) => [row.key, [row.amount, row.reserved]]),
            ),
          ).toEqual({
            "API_KEY:DAY:2026-12-31": ["3", "0"],
            "API_KEY:DAY:2027-01-01": ["2", "2"],
            "API_KEY:MONTH:2026-12-01": ["3", "0"],
            "API_KEY:MONTH:2027-01-01": ["2", "2"],
            "ORGANIZATION:DAY:2026-12-31": ["3", "0"],
            "ORGANIZATION:DAY:2027-01-01": ["2", "2"],
            "ORGANIZATION:DAY:2027-01-02": ["4", "0"],
            "ORGANIZATION:MONTH:2026-12-01": ["3", "0"],
            "ORGANIZATION:MONTH:2027-01-01": ["6", "2"],
            "PAYER:DAY:2027-01-02": ["4", "0"],
            "PAYER:MONTH:2027-01-01": ["4", "0"],
          });
          const entries = await tx.$queryRawUnsafe<{ payment_id: string }[]>(
            "SELECT payment_id FROM spend_usage_payments",
          );
          expect(entries).toEqual([{ payment_id: "p2" }]);
        },
      );
    }, 300_000);
  },
);
