import { clearUserCache } from "@auth/user-store";
import { spendingPolicyRoutes } from "@routes/spending-policies";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { initApp } from "@/server";
import { AUDIT_DOWN, failAuditInTransaction } from "@/test-support/audit";
import type { SpendDb } from "@/test-support/spend-db";
import {
  actAs,
  ORG_ID,
  OTHER_ORG_ID,
  OTHER_PROJECT_ID,
  PROJECT_ID,
} from "@/test-support/tenancy";

const h = vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = "false";
  return {
    db: null as unknown as SpendDb,
    authenticateRequest: vi.fn(),
  };
});

vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(() => ({
    authenticateRequest: h.authenticateRequest,
    users: { getUser: vi.fn() },
  })),
}));

vi.mock("@4mica/db", async () => {
  const { createSpendDb } = await import("@/test-support/spend-db");
  h.db = createSpendDb();
  return {
    prisma: h.db.prisma,
    Prisma: {
      join: (values: unknown[]) => ({ values }),
      sql: (strings: TemplateStringsArray) => ({ strings }),
    },
    disconnect: vi.fn(async () => {}),
  };
});

const NOW = new Date("2026-11-27T12:00:00.000Z");
const USER_ID = "019fce62-0000-7000-8000-000000000000";
const AGENT_ID = "019fce62-0000-7000-8000-0000000000c1";
const USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const AUTH = { authorization: "Bearer good" };

let app: Awaited<ReturnType<typeof initApp>>;

const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: object,
) =>
  app.inject({
    method,
    url,
    headers: AUTH,
    ...(payload ? { payload } : {}),
  });

const valid = (over: Record<string, unknown> = {}) => ({
  name: "Research budget",
  scope: "ORGANIZATION",
  network: "BASE_SEPOLIA",
  assetAddress: USDC,
  dailyLimit: "100",
  ...over,
});

const PAYER = "0x1111111111111111111111111111111111111111";
const DAY = new Date("2026-11-27T00:00:00.000Z");
const MONTH = new Date("2026-11-01T00:00:00.000Z");

const seedUsage = (
  scope: string,
  scopeId: string,
  day: string,
  month: string,
) =>
  h.db.spendUsageCounter.seed(
    ...[
      { period: "DAY", periodStart: DAY, amount: day },
      { period: "MONTH", periodStart: MONTH, amount: month },
    ].map((row) => ({
      organizationId: ORG_ID,
      scope,
      scopeId,
      network: "BASE_SEPOLIA",
      assetKey: USDC,
      ...row,
    })),
  );

const seedPolicy = (over: Record<string, unknown> = {}) =>
  h.db.spendingPolicy.seed({
    organizationId: ORG_ID,
    name: "Existing",
    scope: "ORGANIZATION",
    network: "BASE_SEPOLIA",
    assetAddress: USDC,
    dailyLimit: "100",
    ...over,
  })[0] as Record<string, unknown>;

const actions = () =>
  h.db.auditLog.create.mock.calls.map(
    ([arg]) => (arg as { data: { action: string } }).data.action,
  );

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  app = await initApp([{ plugin: spendingPolicyRoutes }]);
});

afterAll(async () => {
  await app.close();
  vi.useRealTimers();
});

beforeEach(() => {
  h.db.reset();
  clearUserCache();
  actAs(h.db.tenancy, "FINANCE");
  h.authenticateRequest.mockReset();
  h.authenticateRequest.mockResolvedValue({
    isAuthenticated: true,
    status: "signed-in",
    reason: null,
    toAuth: () => ({
      tokenType: "session_token",
      userId: "user_123",
      sessionId: "sess_123",
      sessionClaims: { sub: "user_123", sid: "sess_123" },
    }),
  });
  h.db.user.upsert.mockResolvedValue({
    id: USER_ID,
    clerkUserId: "user_123",
    email: "ada@example.com",
    name: "Ada",
    avatarUrl: null,
    banned: false,
    locked: false,
    deletedAt: null,
  });
});

describe("spending policy CRUD", () => {
  it("creates a monitor-only policy for a finance member and audits it", async () => {
    const res = await send("POST", "/me/spending-policies", valid());
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({
      id: expect.any(String),
      name: "Research budget",
      scope: "ORGANIZATION",
      agentId: null,
      network: "BASE_SEPOLIA",
      assetAddress: USDC,
      dailyLimit: "100",
      monthlyLimit: null,
      alertThresholds: [80, 100],
      enabled: true,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      createdBy: null,
      usage: {
        asset: { network: "BASE_SEPOLIA", assetAddress: USDC },
        spentToday: "0",
        spentThisMonth: "0",
      },
    });
    expect(h.db.spendingPolicy.rows[0]).toMatchObject({
      organizationId: ORG_ID,
      createdById: USER_ID,
      projectId: null,
    });
    expect(actions()).toContain("spending_policy.created");
  });

  it("ignores the enforcement fields that no longer exist", async () => {
    const res = await send(
      "POST",
      "/me/spending-policies",
      valid({
        mode: "ENFORCE",
        perPaymentLimit: "1",
        approvalThreshold: "5",
        approvalsRequired: 2,
        allowedRecipients: ["0x6c5CC69E4C4863DbC3439Ab2673806ea7715eBD5"],
      }),
    );

    expect(res.statusCode).toBe(201);
    const row = h.db.spendingPolicy.rows[0] as Record<string, unknown>;
    for (const field of [
      "mode",
      "perPaymentLimit",
      "approvalThreshold",
      "approvalsRequired",
      "allowedRecipients",
      "frozenAt",
      "apiKeyId",
    ]) {
      expect(row, field).not.toHaveProperty(field);
      expect(res.json(), field).not.toHaveProperty(field);
    }
  });

  it("creates no policy when its audit entry cannot be written", async () => {
    const tx = failAuditInTransaction(h.db.prisma, {
      $executeRaw: vi.fn(async () => 0),
      spendingPolicy: {
        create: vi.fn(async () => ({
          id: "019fce62-0000-7000-8000-0000000000e9",
          projectId: null,
        })),
      },
    });

    const res = await send("POST", "/me/spending-policies", valid());

    expect(res.statusCode).toBe(500);
    expect(tx.spendingPolicy.create).toHaveBeenCalledOnce();
    expect(h.db.spendingPolicy.rows).toEqual([]);
    await expect(
      (h.db.prisma.$transaction as ReturnType<typeof vi.fn>).mock.results.at(-1)
        ?.value,
    ).rejects.toBe(AUDIT_DOWN);
    expect(actions()).not.toContain("spending_policy.created");
  });

  it("forbids viewers and developers from writing", async () => {
    for (const role of ["VIEWER", "DEVELOPER"] as const) {
      actAs(h.db.tenancy, role);
      expect(
        (await send("POST", "/me/spending-policies", valid())).statusCode,
      ).toBe(403);
    }
    expect(h.db.spendingPolicy.rows).toEqual([]);
  });

  it("requires a network, a limit and a matching target", async () => {
    const noNetwork = await send(
      "POST",
      "/me/spending-policies",
      valid({ network: undefined }),
    );
    expect(noNetwork.statusCode).toBe(400);
    expect(noNetwork.json().issues[0].path).toBe("network");

    const noLimit = await send(
      "POST",
      "/me/spending-policies",
      valid({ dailyLimit: null, monthlyLimit: null }),
    );
    expect(noLimit.statusCode).toBe(400);
    expect(noLimit.json().issues).toEqual([
      expect.objectContaining({ path: "dailyLimit" }),
    ]);

    const noTarget = await send(
      "POST",
      "/me/spending-policies",
      valid({ scope: "AGENT" }),
    );
    expect(noTarget.statusCode).toBe(400);
    expect(noTarget.json().issues[0].path).toBe("agentId");

    const stray = await send(
      "POST",
      "/me/spending-policies",
      valid({ agentId: AGENT_ID }),
    );
    expect(stray.statusCode).toBe(400);
    expect(stray.json().issues[0].path).toBe("agentId");

    for (const scope of ["PROJECT", "API_KEY"]) {
      expect(
        (await send("POST", "/me/spending-policies", valid({ scope })))
          .statusCode,
      ).toBe(400);
    }
    expect(h.db.spendingPolicy.rows).toEqual([]);
  });

  it("404s an agent outside the organization or invisible to the caller", async () => {
    h.db.agent.seed({
      id: AGENT_ID,
      organizationId: OTHER_ORG_ID,
      projectId: OTHER_PROJECT_ID,
      project: { restricted: false, members: [] },
    });
    expect(
      (
        await send(
          "POST",
          "/me/spending-policies",
          valid({ scope: "AGENT", agentId: AGENT_ID }),
        )
      ).statusCode,
    ).toBe(404);

    h.db.agent.rows.length = 0;
    h.db.agent.seed({
      id: AGENT_ID,
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      project: { restricted: true, members: [] },
    });
    expect(
      (
        await send(
          "POST",
          "/me/spending-policies",
          valid({ scope: "AGENT", agentId: AGENT_ID }),
        )
      ).statusCode,
    ).toBe(404);
    expect(h.db.spendingPolicy.rows).toEqual([]);
  });

  it("stores an agent policy with the agent's project", async () => {
    h.db.agent.seed({
      id: AGENT_ID,
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      project: { restricted: false, members: [] },
    });
    const res = await send(
      "POST",
      "/me/spending-policies",
      valid({ scope: "AGENT", agentId: AGENT_ID }),
    );
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ scope: "AGENT", agentId: AGENT_ID });
    expect(h.db.spendingPolicy.rows[0]).toMatchObject({
      agentId: AGENT_ID,
      projectId: PROJECT_ID,
    });
  });

  it("lists with usage and filters by scope, for any member", async () => {
    actAs(h.db.tenancy, "VIEWER");
    h.db.agent.seed({
      id: AGENT_ID,
      organizationId: ORG_ID,
      payerWallet: { address: PAYER, network: "BASE_SEPOLIA" },
    });
    seedPolicy({ name: "A" });
    seedPolicy({ name: "B", scope: "AGENT", agentId: AGENT_ID });
    seedPolicy({ name: "gone", deletedAt: NOW });
    seedPolicy({ name: "foreign", organizationId: OTHER_ORG_ID });
    seedUsage("ORGANIZATION", ORG_ID, "7", "12");
    seedUsage("PAYER", PAYER, "3", "4");

    const all = await send("GET", "/me/spending-policies");
    expect(all.json().items.map((p: { name: string }) => p.name)).toEqual([
      "A",
      "B",
    ]);
    expect(all.json().items[0].usage).toEqual({
      asset: { network: "BASE_SEPOLIA", assetAddress: USDC },
      spentToday: "7",
      spentThisMonth: "12",
    });
    expect(all.json().items[1].usage).toMatchObject({
      spentToday: "3",
      spentThisMonth: "4",
    });

    const agents = await send("GET", "/me/spending-policies?scope=AGENT");
    expect(agents.json().items.map((p: { name: string }) => p.name)).toEqual([
      "B",
    ]);
  });

  it("pages the list and reports the total", async () => {
    actAs(h.db.tenancy, "VIEWER");
    for (const name of ["A", "B", "C"]) {
      seedPolicy({ name });
    }

    const first = await send("GET", "/me/spending-policies?limit=2");
    expect(first.json()).toMatchObject({ total: 3, page: 1, limit: 2 });
    expect(first.json().items.map((p: { name: string }) => p.name)).toEqual([
      "A",
      "B",
    ]);

    const second = await send("GET", "/me/spending-policies?limit=2&page=2");
    expect(second.json().items.map((p: { name: string }) => p.name)).toEqual([
      "C",
    ]);

    expect(
      (await send("GET", "/me/spending-policies?page=100000")).statusCode,
    ).toBe(400);
  });

  it("reads one policy with its usage, and 404s a foreign one", async () => {
    actAs(h.db.tenancy, "VIEWER");
    const policy = seedPolicy({ name: "Mine" });
    const foreign = seedPolicy({ organizationId: OTHER_ORG_ID });

    const res = await send("GET", `/me/spending-policies/${policy.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: policy.id, name: "Mine" });

    expect(
      (await send("GET", `/me/spending-policies/${foreign.id}`)).statusCode,
    ).toBe(404);
  });

  it("updates, rejecting a change that leaves no limit or no network", async () => {
    const policy = seedPolicy();

    const noNetwork = await send(
      "PATCH",
      `/me/spending-policies/${policy.id}`,
      {
        network: null,
      },
    );
    expect(noNetwork.statusCode).toBe(400);

    const noLimit = await send("PATCH", `/me/spending-policies/${policy.id}`, {
      dailyLimit: null,
    });
    expect(noLimit.statusCode).toBe(400);
    expect(noLimit.json().issues[0].path).toBe("dailyLimit");

    const ok = await send("PATCH", `/me/spending-policies/${policy.id}`, {
      dailyLimit: null,
      monthlyLimit: "500",
      alertThresholds: [100, 50, 50],
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      dailyLimit: null,
      monthlyLimit: "500",
      alertThresholds: [50, 100],
    });
    expect(actions()).toEqual(["spending_policy.updated"]);
  });

  it("soft-deletes and 404s a foreign or deleted policy", async () => {
    const foreign = seedPolicy({ organizationId: OTHER_ORG_ID });
    expect(
      (await send("DELETE", `/me/spending-policies/${foreign.id}`)).statusCode,
    ).toBe(404);
    expect(
      (
        await send("PATCH", `/me/spending-policies/${foreign.id}`, {
          name: "x",
        })
      ).statusCode,
    ).toBe(404);

    const policy = seedPolicy();
    expect(
      (await send("DELETE", `/me/spending-policies/${policy.id}`)).statusCode,
    ).toBe(204);
    expect(
      h.db.spendingPolicy.rows.find((row) => row.id === policy.id)?.deletedAt,
    ).toEqual(NOW);
    expect(
      (await send("DELETE", `/me/spending-policies/${policy.id}`)).statusCode,
    ).toBe(404);
  });

  it("has no freeze or unfreeze endpoints", async () => {
    const policy = seedPolicy();
    for (const action of ["freeze", "unfreeze"]) {
      expect(
        (await send("POST", `/me/spending-policies/${policy.id}/${action}`))
          .statusCode,
      ).toBe(404);
    }
  });
});
