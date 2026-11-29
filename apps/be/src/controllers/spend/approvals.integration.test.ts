import { randomUUID } from "node:crypto";
import type { Visibility } from "@auth/visibility";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.INTEGRATION_DATABASE_URL;

const USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const PAYER = "0x1111111111111111111111111111111111111111";
const RECIPIENT = "0x6c5cc69e4c4863dbc3439ab2673806ea7715ebd5";

type Db = typeof import("@4mica/db");
type Decide = typeof import("./decide");
type Approvals = typeof import("@controllers/approvals/repository");
type Policies = typeof import("@controllers/spending-policies/repository");

describe.skipIf(!url)(
  "pending approvals and policy changes on real Postgres",
  () => {
    let db: Db["prisma"];
    let authorizeSpend: Decide["authorizeSpend"];
    let decideApproval: Approvals["decideApproval"];
    let updatePolicy: Policies["updatePolicy"];
    const orgs: string[] = [];
    const users: string[] = [];

    beforeAll(async () => {
      process.env.DATABASE_URL = url;
      db = (await import("@4mica/db")).prisma;
      authorizeSpend = (await import("./decide")).authorizeSpend;
      decideApproval = (await import("@controllers/approvals/repository"))
        .decideApproval;
      updatePolicy = (await import("@controllers/spending-policies/repository"))
        .updatePolicy;
    });

    afterAll(async () => {
      if (!db) {
        return;
      }
      await db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('fourmica.audit_retention', 'on', true)`;
        await tx.auditLog.deleteMany({
          where: { organizationId: { in: orgs } },
        });
        await tx.organization.deleteMany({ where: { id: { in: orgs } } });
        await tx.user.deleteMany({ where: { id: { in: users } } });
      });
      await db.$disconnect();
    });

    const seed = async () => {
      const org = await db.organization.create({ data: { name: "approvals" } });
      orgs.push(org.id);
      const user = await db.user.create({
        data: { clerkUserId: `user_${randomUUID()}`, name: "Approver" },
      });
      users.push(user.id);
      await db.membership.create({
        data: { organizationId: org.id, userId: user.id, role: "OWNER" },
      });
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
      const policy = await db.spendingPolicy.create({
        data: {
          organizationId: org.id,
          name: "Approve above 5",
          scope: "ORGANIZATION",
          mode: "ENFORCE",
          network: "BASE_SEPOLIA",
          assetAddress: USDC,
          approvalThreshold: "5",
          approvalsRequired: 1,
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
      const outcome = await authorizeSpend({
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
        amount: "10",
        payerAddress: PAYER,
        recipientAddress: RECIPIENT,
        reqId: null,
      });
      if (outcome.kind !== "ok" || !outcome.row.approvalRequestId) {
        throw new Error("expected a pending approval");
      }
      const scope = {
        orgId: org.id,
        userId: user.id,
        projects: null,
      } as unknown as Visibility;
      return {
        orgId: org.id,
        policyId: policy.id,
        authorizationId: outcome.row.id,
        approvalId: outcome.row.approvalRequestId,
        vote: () =>
          db.$transaction((tx) =>
            decideApproval(
              tx,
              scope,
              outcome.row.approvalRequestId as string,
              "APPROVE",
              null,
            ),
          ),
        raiseQuorum: (hold?: () => void) =>
          db.$transaction(
            async (tx) => {
              await updatePolicy(
                org.id,
                policy.id,
                { approvalsRequired: 2 },
                {},
                tx,
              );
              if (hold) {
                hold();
                await tx.$executeRaw`SELECT pg_sleep(0.5)`;
              }
            },
            { timeout: 10_000 },
          ),
      };
    };

    const state = async (subject: Awaited<ReturnType<typeof seed>>) => ({
      authorization: (
        await db.spendAuthorization.findUniqueOrThrow({
          where: { id: subject.authorizationId },
        })
      ).status,
      approval: await db.approvalRequest.findUniqueOrThrow({
        where: { id: subject.approvalId },
        select: { status: true, requiredApprovals: true, policySnapshot: true },
      }),
    });

    it("snapshots the policies that triggered the approval", async () => {
      const subject = await seed();
      const { approval } = await state(subject);
      expect(approval.policySnapshot).toMatchObject({
        requiredApprovals: 1,
        policies: [
          {
            id: subject.policyId,
            approvalThreshold: "5",
            approvalsRequired: 1,
          },
        ],
      });
    });

    it("makes a final vote wait for a concurrent quorum increase and then honour it", async () => {
      const subject = await seed();
      let held!: () => void;
      const holding = new Promise<void>((resolve) => {
        held = resolve;
      });
      const change = subject.raiseQuorum(held);
      await holding;
      const vote = subject.vote();
      await Promise.all([change, vote]);

      const after = await state(subject);
      expect(after.authorization).toBe("PENDING_APPROVAL");
      expect(after.approval).toMatchObject({
        status: "PENDING",
        requiredApprovals: 2,
      });
    }, 60_000);

    it("serializes racing quorum changes and final votes into one of the two orders", async () => {
      for (let round = 0; round < 15; round++) {
        const subject = await seed();
        await Promise.all([subject.raiseQuorum(), subject.vote()]);
        const after = await state(subject);
        const voteFirst =
          after.authorization === "RESERVED" &&
          after.approval.status === "APPROVED";
        const changeFirst =
          after.authorization === "PENDING_APPROVAL" &&
          after.approval.status === "PENDING" &&
          after.approval.requiredApprovals === 2;
        expect(voteFirst || changeFirst, JSON.stringify(after)).toBe(true);
      }
    }, 120_000);
  },
);
