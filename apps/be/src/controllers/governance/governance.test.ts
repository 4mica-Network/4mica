import type { OrgRole } from "@4mica/db";
import { clearUserCache } from "@auth/user-store";
import { governanceRoutes } from "@routes/governance";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initApp } from "@/server";
import { AUDIT_DOWN, failAuditInTransaction } from "@/test-support/audit";
import { actAs, ORG_ID, visibilityRows } from "@/test-support/tenancy";

const { authenticateRequest, getUser, db, claims } = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  getUser: vi.fn(),
  claims: { fva: [1, -1] as number[] | undefined },
  db: {
    membership: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    auditLog: { create: vi.fn() },
    project: { findFirst: vi.fn(), findMany: vi.fn() },
    user: { findUnique: vi.fn(), upsert: vi.fn() },
    securitySettings: { findUnique: vi.fn() },
    ssoConnection: { findMany: vi.fn() },
    governanceSettings: { findUnique: vi.fn(), upsert: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(() => ({ authenticateRequest, users: { getUser } })),
}));

vi.mock("@4mica/db", () => ({ prisma: db, disconnect: vi.fn(async () => {}) }));

const USER_ID = "019fce62-0000-7000-8000-000000000000";
const MEMBER_ID = "019fce62-0000-7000-8000-000000000001";
const STRANGER_ID = "019fce62-0000-7000-8000-000000000002";
const AUTH = { authorization: "Bearer good" };

const AUTH_USER = {
  id: USER_ID,
  clerkUserId: "user_123",
  email: "ada@example.com",
  name: "Ada Lovelace",
  avatarUrl: null,
  banned: false,
  locked: false,
  deletedAt: null,
};

const call = async (
  method: "GET" | "PUT",
  payload?: Record<string, unknown>,
) => {
  const instance = await initApp([{ plugin: governanceRoutes }]);
  const res = await instance.inject({
    method,
    url: "/me/organization/governance",
    headers: AUTH,
    ...(payload ? { payload } : {}),
  });
  await instance.close();
  return res;
};

const auditActions = () =>
  db.auditLog.create.mock.calls.map(
    ([arg]) => (arg as { data: { action: string } }).data.action,
  );

const as = (role: OrgRole) => actAs(db, role);

describe("governance settings", () => {
  beforeEach(() => {
    for (const group of Object.values(db)) {
      if (typeof group === "function") {
        (group as ReturnType<typeof vi.fn>).mockReset();
        continue;
      }
      for (const fn of Object.values(group)) {
        fn.mockReset();
      }
    }
    authenticateRequest.mockReset();
    clearUserCache();
    claims.fva = [1, -1];
    authenticateRequest.mockImplementation(async () => ({
      isAuthenticated: true,
      status: "signed-in",
      reason: null,
      toAuth: () => ({
        tokenType: "session_token",
        userId: "user_123",
        sessionId: "sess_123",
        sessionClaims: {
          sub: "user_123",
          sid: "sess_123",
          ...(claims.fva ? { fva: claims.fva } : {}),
        },
      }),
    }));
    db.user.upsert.mockResolvedValue(AUTH_USER);
    db.user.findUnique.mockResolvedValue(AUTH_USER);
    db.securitySettings.findUnique.mockResolvedValue(null);
    db.ssoConnection.findMany.mockResolvedValue([]);
    db.$queryRaw.mockImplementation(
      async (strings: TemplateStringsArray, ...values: unknown[]) =>
        (await visibilityRows(db, strings, values)) ?? [],
    );
    db.$transaction.mockImplementation(async (arg: unknown) =>
      typeof arg === "function"
        ? (arg as (tx: unknown) => unknown)(db)
        : Promise.all(arg as Promise<unknown>[]),
    );
    as("OWNER");
  });

  it("answers the defaults when nothing is stored", async () => {
    as("VIEWER");
    db.governanceSettings.findUnique.mockResolvedValue(null);

    const res = await call("GET");

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      financeRecipientIds: [],
      auditRetentionDays: null,
    });
    expect(db.governanceSettings.findUnique.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
    });
  });

  it("answers only the finance recipients and the audit retention", async () => {
    as("FINANCE");
    db.governanceSettings.findUnique.mockResolvedValue({
      financeRecipientIds: [MEMBER_ID],
      auditRetentionDays: 365,
    });

    const res = await call("GET");

    expect(res.json()).toEqual({
      financeRecipientIds: [MEMBER_ID],
      auditRetentionDays: 365,
    });
    expect(db.governanceSettings.findUnique.mock.calls[0][0].select).toEqual({
      financeRecipientIds: true,
      auditRetentionDays: true,
    });
  });

  it.each([
    "ADMIN",
    "FINANCE",
    "DEVELOPER",
  ] as const)("refuses a change from %s, who cannot manage governance", async (role) => {
    as(role);

    const res = await call("PUT", { auditRetentionDays: 365 });

    expect(res.statusCode).toBe(403);
    expect(db.governanceSettings.upsert).not.toHaveBeenCalled();
  });

  it("asks an owner without a recent sign-in to sign in again", async () => {
    claims.fva = [60, -1];

    const res = await call("PUT", { auditRetentionDays: 365 });

    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("reauth_required");
    expect(db.governanceSettings.upsert).not.toHaveBeenCalled();
  });

  it("rejects out-of-range values", async () => {
    const res = await call("PUT", {
      financeRecipientIds: ["not-a-uuid"],
      auditRetentionDays: 7,
    });

    expect(res.statusCode).toBe(400);
    expect(
      res.json().issues.map((issue: { path: string }) => issue.path),
    ).toEqual(["financeRecipientIds.0", "auditRetentionDays"]);
  });

  it("refuses finance recipients who are not members", async () => {
    db.membership.findMany.mockResolvedValue([{ userId: MEMBER_ID }]);

    const res = await call("PUT", {
      financeRecipientIds: [MEMBER_ID, STRANGER_ID],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().issues).toEqual([
      {
        path: "financeRecipientIds",
        message: `${STRANGER_ID} is not a member of this organization`,
      },
    ]);
    expect(db.membership.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG_ID,
      userId: { in: [MEMBER_ID, STRANGER_ID] },
    });
    expect(db.governanceSettings.upsert).not.toHaveBeenCalled();
    expect(auditActions()).toEqual([]);
  });

  it("saves the settings and audits the change", async () => {
    db.membership.findMany.mockResolvedValue([{ userId: MEMBER_ID }]);
    const saved = { financeRecipientIds: [MEMBER_ID], auditRetentionDays: 365 };
    db.governanceSettings.upsert.mockResolvedValue(saved);

    const res = await call("PUT", {
      financeRecipientIds: [MEMBER_ID, MEMBER_ID.toUpperCase()],
      auditRetentionDays: 365,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(saved);
    const args = db.governanceSettings.upsert.mock.calls[0][0];
    expect(args.where).toEqual({ organizationId: ORG_ID });
    expect(args.update).toEqual(saved);
    expect(args.create).toEqual({ ...saved, organizationId: ORG_ID });
    expect(db.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: "governance.updated",
      targetType: "organization",
      targetId: ORG_ID,
      metadata: saved,
    });
  });

  it("ignores the approval settings that no longer exist", async () => {
    db.governanceSettings.upsert.mockResolvedValue({
      financeRecipientIds: [],
      auditRetentionDays: null,
    });

    const res = await call("PUT", {
      approvalsRequired: 2,
      governedActions: ["wallet.remove"],
      approvalTtlHours: 24,
      auditRetentionDays: null,
    });

    expect(res.statusCode).toBe(200);
    expect(db.governanceSettings.upsert.mock.calls[0][0].update).toEqual({
      auditRetentionDays: null,
    });
  });

  it("saves nothing when the change cannot be audited", async () => {
    const tx = failAuditInTransaction(db, {
      governanceSettings: {
        upsert: vi.fn().mockResolvedValue({
          financeRecipientIds: [],
          auditRetentionDays: 90,
        }),
      },
    });

    const res = await call("PUT", { auditRetentionDays: 90 });

    expect(res.statusCode).toBe(500);
    expect(tx.governanceSettings.upsert).toHaveBeenCalledOnce();
    expect(db.governanceSettings.upsert).not.toHaveBeenCalled();
    await expect(db.$transaction.mock.results.at(-1)?.value).rejects.toBe(
      AUDIT_DOWN,
    );
  });
});
