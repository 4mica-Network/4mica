import { type OrgRole, Prisma } from "@4mica/db";
import { clearUserCache } from "@auth/user-store";
import { organizationRoutes } from "@routes/organizations";
import { clearClerkUserCache } from "@services/clerk-users";
import { hashSecret } from "@utils/secrets";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initApp } from "@/server";
import { AUDIT_DOWN, failAuditInTransaction } from "@/test-support/audit";
import {
  actAs,
  membershipRow,
  ORG_ID,
  OTHER_ORG_ID,
} from "@/test-support/tenancy";

const { authenticateRequest, getUser, getSessionList, revokeSession, db } =
  vi.hoisted(() => {
    const db = {
      membership: {
        findFirst: vi.fn(),
        findMany: vi.fn(),
        findUnique: vi.fn(),
        findUniqueOrThrow: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
      auditLog: { create: vi.fn(), findMany: vi.fn() },
      cliSession: { updateMany: vi.fn() },
      organizationDomain: { findFirst: vi.fn() },
      organization: {
        findFirst: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      invitation: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      user: {
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        upsert: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      securitySettings: { findUnique: vi.fn() },
      ssoConnection: { findMany: vi.fn() },
      externalOperation: { create: vi.fn(), update: vi.fn() },
      $queryRaw: vi.fn(),
      $transaction: vi.fn(),
    };
    return {
      authenticateRequest: vi.fn(),
      getUser: vi.fn(),
      getSessionList: vi.fn(),
      revokeSession: vi.fn(),
      db,
    };
  });

vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(() => ({
    authenticateRequest,
    users: { getUser },
    sessions: { getSessionList, revokeSession },
  })),
}));

vi.mock("@4mica/db", async () => {
  const { sqltag, join, empty } = await import("@prisma/client/runtime/client");
  return {
    Prisma: { sql: sqltag, join, empty },
    prisma: db,
    disconnect: vi.fn(async () => {}),
  };
});

const USER_ID = "019fce62-0000-7000-8000-000000000000";
const OTHER_USER_ID = "019fce62-0000-7000-8000-000000000001";
const INVITATION_ID = "019fce62-0000-7000-8000-0000000000c3";
const TOKEN = "4mica_inv_abcdefghijklmnopqrstuvwxyz0123456789";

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

const signedIn = (fva: unknown = [1, -1]) => ({
  isAuthenticated: true,
  status: "signed-in",
  reason: null,
  toAuth: () => ({
    tokenType: "session_token",
    userId: "user_123",
    sessionId: "sess_123",
    sessionClaims: { sub: "user_123", sid: "sess_123", fva },
  }),
});

const AUTH = { authorization: "Bearer good" };
const TEAM = { ...AUTH, "x-org-id": ORG_ID };

const orgRow = (over: Record<string, unknown> = {}) => ({
  id: ORG_ID,
  handle: "acme",
  name: "Acme",
  bio: null,
  avatarUrl: null,
  personal: false,
  createdAt: new Date("2026-11-01T00:00:00Z"),
  _count: { memberships: 2 },
  ...over,
});

const ownerTransferringTo = (target: Record<string, unknown>) =>
  db.membership.findUnique.mockImplementation(
    async ({
      where,
    }: {
      where: { organizationId_userId: { userId: string } };
    }) =>
      where.organizationId_userId.userId === USER_ID
        ? memberRow(USER_ID, "OWNER")
        : target,
  );

const memberRow = (userId: string, role: string) => ({
  role,
  createdAt: new Date("2026-11-01T00:00:00Z"),
  user: {
    id: userId,
    name: "Someone",
    username: "someone",
    email: `${userId}@example.com`,
    avatarUrl: null,
  },
});

const actInTeam = (role: OrgRole) => {
  actAs(db, role);
  db.membership.findFirst.mockImplementation(async () =>
    membershipRow(role, ORG_ID, false),
  );
};

const invitationByToken = (over: Record<string, unknown> = {}) => ({
  id: INVITATION_ID,
  email: "ada@example.com",
  role: "DEVELOPER",
  expiresAt: new Date(Date.now() + 86_400_000),
  acceptedAt: null,
  declinedAt: null,
  revokedAt: null,
  organizationId: ORG_ID,
  organization: {
    id: ORG_ID,
    name: "Acme",
    handle: "acme",
    avatarUrl: null,
    deletedAt: null,
  },
  invitedBy: { name: "Grace" },
  ...over,
});

const app = () => initApp([{ plugin: organizationRoutes }]);

const auditActions = () =>
  db.auditLog.create.mock.calls.map(
    ([arg]) => (arg as { data: { action: string } }).data.action,
  );

describe("organization routes", () => {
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
    getUser.mockReset();
    getSessionList.mockReset();
    revokeSession.mockReset();
    clearUserCache();
    clearClerkUserCache();

    authenticateRequest.mockResolvedValue(signedIn());
    db.user.upsert.mockResolvedValue(AUTH_USER);
    db.$transaction.mockImplementation(async (arg: unknown) =>
      typeof arg === "function"
        ? (arg as (tx: unknown) => unknown)(db)
        : Promise.all(arg as Promise<unknown>[]),
    );
    actAs(db);
    db.ssoConnection.findMany.mockResolvedValue([]);
    getUser.mockResolvedValue({ emailAddresses: [] });
  });

  describe("listing and creating", () => {
    it("lists the caller's organizations with their permissions and the default", async () => {
      db.membership.findMany.mockResolvedValue([
        {
          role: "OWNER",
          organization: orgRow({ id: OTHER_ORG_ID, personal: true }),
        },
        { role: "DEVELOPER", organization: orgRow() },
        {
          role: "VIEWER",
          organization: orgRow({ id: "019fce62-0000-7000-8000-0000000000c9" }),
        },
      ]);
      db.user.findUnique.mockResolvedValue({ defaultOrganizationId: null });
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/organizations",
        headers: AUTH,
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.defaultId).toBe(OTHER_ORG_ID);
      expect(body.items[1]).toMatchObject({
        id: ORG_ID,
        role: "DEVELOPER",
        memberCount: 2,
        permissions: [
          "resources.write",
          "resources.read",
          "payments.read",
          "finance.read",
        ],
      });
      expect(body.items[2]).toMatchObject({
        role: "VIEWER",
        permissions: ["resources.read", "payments.read", "finance.read"],
      });
      expect(db.membership.findMany.mock.calls[0][0].where).toMatchObject({
        userId: USER_ID,
        organization: { deletedAt: null },
      });

      await instance.close();
    });

    it("refuses a handle someone already holds", async () => {
      db.organization.findFirst.mockResolvedValue(null);
      db.user.findFirst.mockResolvedValue({ id: OTHER_USER_ID });
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organizations",
        headers: AUTH,
        payload: { name: "Acme", handle: "acme" },
      });

      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe("handle_taken");
      expect(db.organization.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it("refuses a reserved handle", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organizations",
        headers: AUTH,
        payload: { name: "Admins", handle: "admin" },
      });

      expect(res.statusCode).toBe(400);

      await instance.close();
    });

    it("creates the organization with the caller as owner and audits it", async () => {
      db.organization.findFirst.mockResolvedValue(null);
      db.user.findFirst.mockResolvedValue(null);
      db.organization.create.mockResolvedValue(
        orgRow({ _count: { memberships: 1 } }),
      );
      db.auditLog.create.mockResolvedValue({ id: "a" });
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organizations",
        headers: AUTH,
        payload: { name: "Acme", handle: "Acme" },
      });

      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ id: ORG_ID, role: "OWNER" });
      expect(db.organization.create.mock.calls[0][0].data).toMatchObject({
        name: "Acme",
        handle: "acme",
        memberships: { create: { userId: USER_ID, role: "OWNER" } },
        environments: {
          create: [{ kind: "SANDBOX" }, { kind: "PRODUCTION" }],
        },
      });
      expect(auditActions()).toEqual(["org.created"]);

      await instance.close();
    });
  });

  describe("the active organization", () => {
    it("will not change a personal workspace's handle", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "PATCH",
        url: "/me/organization",
        headers: AUTH,
        payload: { handle: "new-handle" },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("personal_organization");

      await instance.close();
    });

    it("lets an owner set the organization's bio", async () => {
      actInTeam("OWNER");
      db.membership.findFirst.mockImplementation(async () => ({
        ...membershipRow("OWNER", ORG_ID, false),
        organization: orgRow({ bio: "We build agents." }),
      }));
      db.auditLog.create.mockResolvedValue({ id: "a" });
      const instance = await app();

      const res = await instance.inject({
        method: "PATCH",
        url: "/me/organization",
        headers: TEAM,
        payload: { bio: "  We build agents.  " },
      });

      expect(res.statusCode).toBe(200);
      expect(db.organization.update.mock.calls[0][0]).toMatchObject({
        where: { id: ORG_ID },
        data: { bio: "We build agents." },
      });
      expect(auditActions()).toEqual(["org.updated"]);
      expect(res.json().bio).toBe("We build agents.");

      await instance.close();
    });

    it("clears the bio when it is sent empty", async () => {
      actInTeam("OWNER");
      db.membership.findFirst.mockImplementation(async () => ({
        ...membershipRow("OWNER", ORG_ID, false),
        organization: orgRow({ bio: "We build agents." }),
      }));
      db.auditLog.create.mockResolvedValue({ id: "a" });
      const instance = await app();

      const res = await instance.inject({
        method: "PATCH",
        url: "/me/organization",
        headers: TEAM,
        payload: { bio: "   " },
      });

      expect(res.statusCode).toBe(200);
      expect(db.organization.update.mock.calls[0][0].data).toEqual({
        bio: null,
      });

      await instance.close();
    });

    it("lets only an owner change the bio", async () => {
      actInTeam("ADMIN");
      const instance = await app();

      const res = await instance.inject({
        method: "PATCH",
        url: "/me/organization",
        headers: TEAM,
        payload: { name: "Acme Labs", bio: "Hello" },
      });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({
        error: "forbidden",
        permission: "org.profile",
      });
      expect(db.organization.update).not.toHaveBeenCalled();

      await instance.close();
    });

    it("keeps a personal workspace's bio on the profile", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "PATCH",
        url: "/me/organization",
        headers: AUTH,
        payload: { bio: "Hello" },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("personal_organization");

      await instance.close();
    });

    it("refuses a bio over 2000 characters", async () => {
      actInTeam("OWNER");
      const instance = await app();

      const res = await instance.inject({
        method: "PATCH",
        url: "/me/organization",
        headers: TEAM,
        payload: { bio: "a".repeat(2001) },
      });

      expect(res.statusCode).toBe(400);
      expect(db.organization.update).not.toHaveBeenCalled();

      await instance.close();
    });

    it("will not delete a personal workspace", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "DELETE",
        url: "/me/organization",
        headers: AUTH,
      });

      expect(res.statusCode).toBe(400);
      expect(db.organization.update).not.toHaveBeenCalled();

      await instance.close();
    });

    it("lets only an owner delete an organization", async () => {
      actInTeam("ADMIN");
      const instance = await app();

      const res = await instance.inject({
        method: "DELETE",
        url: "/me/organization",
        headers: TEAM,
      });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({
        error: "forbidden",
        permission: "org.delete",
      });
      expect(db.organization.update).not.toHaveBeenCalled();

      await instance.close();
    });

    it("soft-deletes, frees the handle and revokes open invitations", async () => {
      actInTeam("OWNER");
      const instance = await app();

      const res = await instance.inject({
        method: "DELETE",
        url: "/me/organization",
        headers: TEAM,
      });

      expect(res.statusCode).toBe(204);
      expect(db.organization.update.mock.calls[0][0]).toMatchObject({
        where: { id: ORG_ID },
        data: { handle: null },
      });
      expect(db.invitation.updateMany.mock.calls[0][0].where).toMatchObject({
        organizationId: ORG_ID,
      });
      expect(auditActions()).toEqual(["org.deleted"]);

      await instance.close();
    });

    it("404s for an organization the caller does not belong to", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/organization/members",
        headers: { ...AUTH, "x-org-id": OTHER_ORG_ID },
      });

      expect(res.statusCode).toBe(404);
      expect(db.membership.findMany).not.toHaveBeenCalled();

      await instance.close();
    });

    it("refuses to let anyone leave their personal workspace", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/leave",
        headers: AUTH,
      });

      expect(res.statusCode).toBe(400);

      await instance.close();
    });

    it("refuses to let the last owner leave while others remain", async () => {
      actInTeam("OWNER");
      db.membership.findMany.mockResolvedValue([
        { userId: USER_ID },
        { userId: OTHER_USER_ID },
      ]);
      db.$queryRaw.mockResolvedValue([{ user_id: USER_ID, active: true }]);
      db.membership.findUnique.mockResolvedValue(memberRow(USER_ID, "OWNER"));
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/leave",
        headers: TEAM,
      });

      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe("last_owner");
      expect(db.membership.delete).not.toHaveBeenCalled();
      expect(db.organization.update).not.toHaveBeenCalled();

      await instance.close();
    });

    it("lets an owner leave when another owner remains", async () => {
      actInTeam("OWNER");
      db.membership.findMany.mockResolvedValue([
        { userId: USER_ID },
        { userId: OTHER_USER_ID },
      ]);
      db.$queryRaw.mockResolvedValue([
        { user_id: USER_ID, active: true },
        { user_id: OTHER_USER_ID, active: true },
      ]);
      db.membership.findUnique.mockResolvedValue(memberRow(USER_ID, "OWNER"));
      db.auditLog.create.mockResolvedValue({ id: "a" });
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/leave",
        headers: TEAM,
      });

      expect(res.statusCode).toBe(204);
      expect(db.membership.delete).toHaveBeenCalled();
      expect(db.organization.update).not.toHaveBeenCalled();
      expect(auditActions()).toEqual(["member.left"]);

      await instance.close();
    });

    it("deletes the organization when its only member leaves", async () => {
      actInTeam("OWNER");
      db.membership.findMany.mockResolvedValue([{ userId: USER_ID }]);
      db.$queryRaw.mockResolvedValue([{ user_id: USER_ID }]);
      db.auditLog.create.mockResolvedValue({ id: "a" });
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/leave",
        headers: TEAM,
      });

      expect(res.statusCode).toBe(204);
      expect(db.organization.update.mock.calls[0][0]).toMatchObject({
        where: { id: ORG_ID },
        data: { handle: null },
      });
      expect(db.membership.delete).not.toHaveBeenCalled();
      expect(auditActions()).toEqual(["org.deleted"]);

      await instance.close();
    });

    it("asks the only member to sign in again before the organization goes", async () => {
      actInTeam("OWNER");
      authenticateRequest.mockResolvedValue(signedIn([60, -1]));
      db.membership.findMany.mockResolvedValue([{ userId: USER_ID }]);
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/leave",
        headers: TEAM,
      });

      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe("reauth_required");
      expect(db.organization.update).not.toHaveBeenCalled();

      await instance.close();
    });
  });

  describe("members", () => {
    it.each([
      "DEVELOPER",
      "VIEWER",
    ] as const)("forbids a %s from changing roles", async (role) => {
      actInTeam(role);
      const instance = await app();

      const res = await instance.inject({
        method: "PATCH",
        url: `/me/organization/members/${OTHER_USER_ID}`,
        headers: TEAM,
        payload: { role: "ADMIN" },
      });

      expect(res.statusCode).toBe(403);
      expect(db.membership.update).not.toHaveBeenCalled();

      await instance.close();
    });

    it("forbids an admin from making someone an owner", async () => {
      actInTeam("ADMIN");
      db.$queryRaw.mockResolvedValue([{ user_id: USER_ID, active: true }]);
      db.membership.findUnique.mockResolvedValue(
        memberRow(OTHER_USER_ID, "DEVELOPER"),
      );
      const instance = await app();

      const res = await instance.inject({
        method: "PATCH",
        url: `/me/organization/members/${OTHER_USER_ID}`,
        headers: TEAM,
        payload: { role: "OWNER" },
      });

      expect(res.statusCode).toBe(403);
      expect(db.membership.update).not.toHaveBeenCalled();

      await instance.close();
    });

    it("forbids an admin from removing an owner", async () => {
      actInTeam("ADMIN");
      db.$queryRaw.mockResolvedValue([
        { user_id: USER_ID, active: true },
        { user_id: OTHER_USER_ID, active: true },
      ]);
      db.membership.findUnique.mockResolvedValue(
        memberRow(OTHER_USER_ID, "OWNER"),
      );
      const instance = await app();

      const res = await instance.inject({
        method: "DELETE",
        url: `/me/organization/members/${OTHER_USER_ID}`,
        headers: TEAM,
      });

      expect(res.statusCode).toBe(403);
      expect(db.membership.delete).not.toHaveBeenCalled();

      await instance.close();
    });

    it("will not demote the last owner", async () => {
      actInTeam("OWNER");
      db.$queryRaw.mockResolvedValue([{ user_id: USER_ID, active: true }]);
      db.membership.findUnique.mockResolvedValue(memberRow(USER_ID, "OWNER"));
      const instance = await app();

      const res = await instance.inject({
        method: "PATCH",
        url: `/me/organization/members/${USER_ID}`,
        headers: TEAM,
        payload: { role: "ADMIN" },
      });

      expect(res.statusCode).toBe(409);
      expect(db.membership.update).not.toHaveBeenCalled();

      await instance.close();
    });

    it("changes a role, locking the owners first, and audits it", async () => {
      actInTeam("OWNER");
      db.$queryRaw.mockResolvedValue([{ user_id: USER_ID, active: true }]);
      db.membership.findUnique.mockResolvedValue(
        memberRow(OTHER_USER_ID, "DEVELOPER"),
      );
      db.membership.update.mockResolvedValue(memberRow(OTHER_USER_ID, "ADMIN"));
      const instance = await app();

      const res = await instance.inject({
        method: "PATCH",
        url: `/me/organization/members/${OTHER_USER_ID}`,
        headers: TEAM,
        payload: { role: "ADMIN" },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        userId: OTHER_USER_ID,
        role: "ADMIN",
      });
      expect(db.$queryRaw).toHaveBeenCalled();
      expect(db.membership.update.mock.calls[0][0].where).toEqual({
        organizationId_userId: {
          organizationId: ORG_ID,
          userId: OTHER_USER_ID,
        },
      });
      expect(db.auditLog.create.mock.calls[0][0].data).toMatchObject({
        organizationId: ORG_ID,
        actorUserId: USER_ID,
        action: "member.role_changed",
        targetId: OTHER_USER_ID,
        metadata: { from: "DEVELOPER", to: "ADMIN" },
      });

      await instance.close();
    });

    it("keeps the old role when the change cannot be audited", async () => {
      actInTeam("OWNER");
      db.membership.findUnique.mockResolvedValue(
        memberRow(OTHER_USER_ID, "DEVELOPER"),
      );
      const tx = failAuditInTransaction(db, {
        $queryRaw: vi
          .fn()
          .mockResolvedValue([{ user_id: USER_ID, active: true }]),
        membership: {
          findUnique: vi
            .fn()
            .mockResolvedValue(memberRow(OTHER_USER_ID, "DEVELOPER")),
          update: vi.fn().mockResolvedValue(memberRow(OTHER_USER_ID, "ADMIN")),
        },
      });
      const instance = await app();

      const res = await instance.inject({
        method: "PATCH",
        url: `/me/organization/members/${OTHER_USER_ID}`,
        headers: TEAM,
        payload: { role: "ADMIN" },
      });

      expect(res.statusCode).toBe(500);
      expect(tx.membership.update).toHaveBeenCalledOnce();
      expect(db.membership.update).not.toHaveBeenCalled();
      await expect(db.$transaction.mock.results.at(-1)?.value).rejects.toBe(
        AUDIT_DOWN,
      );
      expect(db.auditLog.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it("removes a member and keeps the organization's resources", async () => {
      actInTeam("ADMIN");
      db.$queryRaw.mockResolvedValue([{ user_id: USER_ID, active: true }]);
      db.membership.findUnique.mockResolvedValue(
        memberRow(OTHER_USER_ID, "DEVELOPER"),
      );
      const instance = await app();

      const res = await instance.inject({
        method: "DELETE",
        url: `/me/organization/members/${OTHER_USER_ID}`,
        headers: TEAM,
      });

      expect(res.statusCode).toBe(204);
      expect(db.membership.delete).toHaveBeenCalledOnce();
      expect(auditActions()).toEqual(["member.removed"]);

      await instance.close();
    });

    it("transfers ownership and steps the old owner down to admin", async () => {
      actInTeam("OWNER");
      db.$queryRaw.mockResolvedValue([{ user_id: USER_ID, active: true }]);
      ownerTransferringTo(memberRow(OTHER_USER_ID, "ADMIN"));
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/transfer",
        headers: TEAM,
        payload: { userId: OTHER_USER_ID },
      });

      expect(res.statusCode).toBe(204);
      const updates = db.membership.update.mock.calls.map(([arg]) => {
        const call = arg as {
          where: { organizationId_userId: { userId: string } };
          data: { role: string };
        };
        return [call.where.organizationId_userId.userId, call.data.role];
      });
      expect(updates).toEqual([
        [OTHER_USER_ID, "OWNER"],
        [USER_ID, "ADMIN"],
      ]);
      expect(auditActions()).toEqual(["org.transferred"]);

      await instance.close();
    });
  });

  describe("invitations", () => {
    it("will not invite into a personal workspace", async () => {
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/invitations",
        headers: AUTH,
        payload: { emails: ["grace@example.com"] },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("personal_organization");

      await instance.close();
    });

    it("will not let an admin invite an owner", async () => {
      actInTeam("ADMIN");
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/invitations",
        headers: TEAM,
        payload: { emails: ["grace@example.com"], role: "OWNER" },
      });

      expect(res.statusCode).toBe(403);
      expect(db.invitation.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it.each([
      [undefined, "DEVELOPER"],
      ["DEVELOPER", "DEVELOPER"],
      ["VIEWER", "VIEWER"],
      ["FINANCE", "FINANCE"],
    ] as const)("invites with role %s as %s", async (requested, stored) => {
      actInTeam("ADMIN");
      db.membership.findMany.mockResolvedValue([]);
      db.membership.findFirst.mockImplementation(async () => ({
        ...membershipRow("ADMIN", ORG_ID, false),
        organization: { ...orgRow() },
      }));
      db.invitation.create.mockImplementation(
        async ({ data }: { data: { email: string; role: string } }) => ({
          id: INVITATION_ID,
          email: data.email,
          role: data.role,
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
          createdAt: new Date(),
          invitedBy: { id: USER_ID, name: "Ada Lovelace" },
        }),
      );
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/invitations",
        headers: TEAM,
        payload: {
          emails: ["grace@example.com"],
          ...(requested ? { role: requested } : {}),
        },
      });

      expect(res.statusCode).toBe(201);
      expect(res.json().items[0].role).toBe(stored);
      expect(db.invitation.create.mock.calls[0][0].data.role).toBe(stored);

      await instance.close();
    });

    it("rejects the retired MEMBER role", async () => {
      actInTeam("OWNER");
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/invitations",
        headers: TEAM,
        payload: { emails: ["grace@example.com"], role: "MEMBER" },
      });

      expect(res.statusCode).toBe(400);
      expect(db.invitation.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it("rejects inviting someone who is already a member", async () => {
      actInTeam("OWNER");
      db.membership.findMany.mockResolvedValue([
        { user: { email: "Grace@Example.com" } },
      ]);
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/invitations",
        headers: TEAM,
        payload: { emails: ["grace@example.com"] },
      });

      expect(res.statusCode).toBe(400);
      expect(db.invitation.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it("stores only a hash of each token and replaces older open invitations", async () => {
      actInTeam("ADMIN");
      db.membership.findMany.mockResolvedValue([]);
      db.membership.findFirst.mockImplementation(
        async (args: { select?: { organization?: unknown } }) =>
          args.select &&
          "organization" in args.select &&
          !("role" in (args.select as object))
            ? null
            : {
                ...membershipRow("ADMIN", ORG_ID, false),
                organization: { ...orgRow() },
              },
      );
      db.invitation.create.mockImplementation(
        async ({ data }: { data: { email: string } }) => ({
          id: INVITATION_ID,
          email: data.email,
          role: "DEVELOPER",
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
          createdAt: new Date(),
          invitedBy: { id: USER_ID, name: "Ada Lovelace" },
        }),
      );
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/invitations",
        headers: TEAM,
        payload: {
          emails: [
            "Grace@example.com",
            "grace@example.com",
            "alan@example.com",
          ],
        },
      });

      expect(res.statusCode).toBe(201);
      expect(res.json().items).toHaveLength(2);
      expect(db.invitation.updateMany.mock.calls[0][0].where).toMatchObject({
        organizationId: ORG_ID,
        email: { in: ["grace@example.com", "alan@example.com"] },
        acceptedAt: null,
        revokedAt: null,
      });
      for (const [{ data }] of db.invitation.create.mock.calls) {
        expect(data.tokenHash).toMatch(/^[0-9a-f]{64}$/);
        expect(data.organizationId).toBe(ORG_ID);
        expect(data.invitedById).toBe(USER_ID);
      }
      expect(auditActions()).toEqual(["member.invited", "member.invited"]);

      await instance.close();
    });

    it("answers 410 for an expired invitation", async () => {
      db.invitation.findUnique.mockResolvedValue(
        invitationByToken({ expiresAt: new Date(Date.now() - 1000) }),
      );
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: `/me/invitations/${TOKEN}/accept`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(410);
      expect(db.invitation.findUnique.mock.calls[0][0].where).toEqual({
        tokenHash: hashSecret(TOKEN),
      });
      expect(db.membership.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it("refuses an invitation addressed to someone else", async () => {
      db.invitation.findUnique.mockResolvedValue(
        invitationByToken({ email: "grace@example.com" }),
      );
      db.user.findUnique.mockResolvedValue({
        email: "ada@example.com",
        emailVerified: true,
      });
      getUser.mockResolvedValue({
        emailAddresses: [
          {
            emailAddress: "ada@example.com",
            verification: { status: "verified" },
          },
          {
            emailAddress: "grace@example.com",
            verification: { status: "unverified" },
          },
        ],
      });
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: `/me/invitations/${TOKEN}/accept`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe("invitation_email_mismatch");
      expect(db.membership.create).not.toHaveBeenCalled();

      await instance.close();
    });

    it("joins with the invited role when the address is verified in Clerk", async () => {
      db.invitation.findUnique.mockResolvedValue(
        invitationByToken({ email: "ada@work.example", role: "ADMIN" }),
      );
      db.user.findUnique.mockResolvedValue({
        email: "ada@example.com",
        emailVerified: false,
      });
      getUser.mockResolvedValue({
        emailAddresses: [
          {
            emailAddress: "Ada@Work.example",
            verification: { status: "verified" },
          },
        ],
      });
      db.invitation.updateMany.mockResolvedValue({ count: 1 });
      db.membership.findUnique.mockResolvedValue(null);
      db.membership.findUniqueOrThrow.mockResolvedValue({
        role: "ADMIN",
        organization: orgRow(),
      });
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: `/me/invitations/${TOKEN}/accept`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().organization).toMatchObject({
        id: ORG_ID,
        role: "ADMIN",
      });
      expect(db.membership.create.mock.calls[0][0].data).toEqual({
        organizationId: ORG_ID,
        userId: USER_ID,
        role: "ADMIN",
      });
      expect(auditActions()).toEqual(["member.joined"]);

      await instance.close();
    });

    it("answers 410 when the invitation was used between read and accept", async () => {
      db.invitation.findUnique.mockResolvedValue(invitationByToken());
      db.user.findUnique.mockResolvedValue({
        email: "ada@example.com",
        emailVerified: true,
      });
      db.invitation.updateMany.mockResolvedValue({ count: 0 });
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: `/me/invitations/${TOKEN}/accept`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(410);
      expect(db.membership.create).not.toHaveBeenCalled();

      await instance.close();
    });
  });

  describe("public invitation preview", () => {
    const preview = async (token = TOKEN) => {
      const instance = await app();
      const res = await instance.inject({
        method: "GET",
        url: `/v1/invitations/${token}/preview`,
      });
      await instance.close();
      return res;
    };

    it("answers without a session and leaks nothing but the preview", async () => {
      authenticateRequest.mockReset();
      db.invitation.findUnique.mockResolvedValue(
        invitationByToken({
          email: "grace.hopper@navy.example.com",
          organization: {
            id: ORG_ID,
            name: "Acme",
            handle: "acme",
            avatarUrl: "https://cdn.example.com/acme.png",
            deletedAt: null,
          },
        }),
      );

      const res = await preview();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        organization: {
          name: "Acme",
          avatarUrl: "https://cdn.example.com/acme.png",
        },
        invitedBy: { name: "Grace" },
        emailHint: "g***@navy.example.com",
        expiresAt: expect.any(String),
      });
      expect(res.body).not.toContain("grace.hopper");
      expect(res.body).not.toContain(ORG_ID);
      expect(res.body).not.toContain(INVITATION_ID);
      expect(res.body).not.toContain("DEVELOPER");
      expect(res.body).not.toContain('acme"');
      expect(authenticateRequest).not.toHaveBeenCalled();
      expect(db.invitation.findUnique.mock.calls[0][0].where).toEqual({
        tokenHash: hashSecret(TOKEN),
      });
    });

    it("hides an inviter without a name", async () => {
      db.invitation.findUnique.mockResolvedValue(
        invitationByToken({ invitedBy: { name: "  " } }),
      );

      const res = await preview();

      expect(res.statusCode).toBe(200);
      expect(res.json().invitedBy).toBeNull();
    });

    it("answers 404 for an unknown token", async () => {
      db.invitation.findUnique.mockResolvedValue(null);

      const res = await preview();

      expect(res.statusCode).toBe(404);
    });

    it.each([
      ["expired", { expiresAt: new Date(Date.now() - 1000) }],
      ["revoked", { revokedAt: new Date() }],
      ["accepted", { acceptedAt: new Date() }],
    ])("answers 410 for an %s invitation", async (_label, over) => {
      db.invitation.findUnique.mockResolvedValue(invitationByToken(over));

      const res = await preview();

      expect(res.statusCode).toBe(410);
      expect(res.json().error).toBe("invitation_unavailable");
      expect(res.body).not.toContain("ada@example.com");
    });

    it("rejects a token that is not an invitation token before any query", async () => {
      const res = await preview("4mica_sk_live_abcdefghijklmnopqrstuvwxyz");

      expect(res.statusCode).toBe(400);
      expect(db.invitation.findUnique).not.toHaveBeenCalled();
    });
  });

  describe("the finance role", () => {
    it("gives finance read access and finance management but no keys or members", async () => {
      db.membership.findMany.mockResolvedValue([
        { role: "FINANCE", organization: orgRow() },
      ]);
      db.user.findUnique.mockResolvedValue({ defaultOrganizationId: null });
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/organizations",
        headers: AUTH,
      });

      expect(res.json().items[0]).toMatchObject({
        role: "FINANCE",
        permissions: [
          "resources.read",
          "payments.read",
          "finance.read",
          "finance.manage",
          "reports.export",
        ],
      });

      await instance.close();
    });

    it("lets an admin make someone finance", async () => {
      actInTeam("ADMIN");
      db.$queryRaw.mockResolvedValue([{ user_id: USER_ID, active: true }]);
      db.membership.findUnique.mockResolvedValue(
        memberRow(OTHER_USER_ID, "DEVELOPER"),
      );
      db.membership.update.mockResolvedValue(
        memberRow(OTHER_USER_ID, "FINANCE"),
      );
      const instance = await app();

      const res = await instance.inject({
        method: "PATCH",
        url: `/me/organization/members/${OTHER_USER_ID}`,
        headers: TEAM,
        payload: { role: "FINANCE" },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().role).toBe("FINANCE");
      expect(db.membership.update.mock.calls[0][0].data).toEqual({
        role: "FINANCE",
        customRoleId: null,
      });

      await instance.close();
    });
  });

  describe("role grants", () => {
    const patchRole = async (role: string) => {
      const instance = await app();
      const res = await instance.inject({
        method: "PATCH",
        url: `/me/organization/members/${OTHER_USER_ID}`,
        headers: TEAM,
        payload: { role },
      });
      await instance.close();
      return res;
    };

    beforeEach(() => {
      actInTeam("OWNER");
      db.$queryRaw.mockResolvedValue([{ user_id: USER_ID, active: true }]);
      db.membership.findUnique.mockResolvedValue(
        memberRow(OTHER_USER_ID, "DEVELOPER"),
      );
      db.membership.update.mockResolvedValue(memberRow(OTHER_USER_ID, "ADMIN"));
    });

    it.each([
      "ADMIN",
      "FINANCE",
      "OWNER",
    ])("grants %s without asking for approval", async (role) => {
      const res = await patchRole(role);

      expect(res.statusCode).toBe(200);
      expect(db.membership.update).toHaveBeenCalledOnce();
    });

    it("404s a role change for someone who is not a member", async () => {
      db.membership.findUnique.mockResolvedValue(null);

      const res = await patchRole("ADMIN");

      expect(res.statusCode).toBe(404);
      expect(db.membership.update).not.toHaveBeenCalled();
    });

    it("invites admins without asking for approval", async () => {
      actInTeam("ADMIN");
      db.membership.findMany.mockResolvedValue([]);
      db.membership.findFirst.mockImplementation(async () => ({
        ...membershipRow("ADMIN", ORG_ID, false),
        organization: { ...orgRow() },
      }));
      db.invitation.create.mockImplementation(
        async ({ data }: { data: { email: string; role: string } }) => ({
          id: INVITATION_ID,
          email: data.email,
          role: data.role,
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
          createdAt: new Date(),
          invitedBy: { id: USER_ID, name: "Ada Lovelace" },
        }),
      );
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/invitations",
        headers: TEAM,
        payload: {
          emails: ["grace@example.com", "alan@example.com"],
          role: "ADMIN",
        },
      });

      expect(res.statusCode).toBe(201);
      expect(db.invitation.create).toHaveBeenCalledTimes(2);

      await instance.close();
    });

    it("refuses to let an owner leave when every other owner is suspended", async () => {
      actInTeam("OWNER");
      db.membership.findMany.mockResolvedValue([
        { userId: USER_ID },
        { userId: OTHER_USER_ID },
      ]);
      db.$queryRaw.mockResolvedValue([
        { user_id: USER_ID, active: true },
        { user_id: OTHER_USER_ID, active: false },
      ]);
      db.membership.findUnique.mockResolvedValue(memberRow(USER_ID, "OWNER"));
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/leave",
        headers: TEAM,
      });

      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe("last_owner");
      expect(db.membership.delete).not.toHaveBeenCalled();

      await instance.close();
    });

    it("refuses to transfer ownership to a suspended member", async () => {
      actInTeam("OWNER");
      db.$queryRaw.mockResolvedValue([{ user_id: USER_ID, active: true }]);
      ownerTransferringTo({
        ...memberRow(OTHER_USER_ID, "ADMIN"),
        suspendedAt: new Date(),
      });
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/transfer",
        headers: TEAM,
        payload: { userId: OTHER_USER_ID },
      });

      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe("member_suspended");
      expect(db.membership.update).not.toHaveBeenCalled();

      await instance.close();
    });

    it("refuses a transfer from an owner demoted after the request was authorized", async () => {
      actInTeam("OWNER");
      db.$queryRaw.mockResolvedValue([]);
      db.membership.findUnique.mockImplementation(
        async ({
          where,
        }: {
          where: { organizationId_userId: { userId: string } };
        }) => memberRow(where.organizationId_userId.userId, "ADMIN"),
      );
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/transfer",
        headers: TEAM,
        payload: { userId: OTHER_USER_ID },
      });

      expect(res.statusCode).toBe(403);
      expect(db.membership.update).not.toHaveBeenCalled();

      await instance.close();
    });

    it("transfers ownership without asking for approval", async () => {
      ownerTransferringTo(memberRow(OTHER_USER_ID, "ADMIN"));
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/transfer",
        headers: TEAM,
        payload: { userId: OTHER_USER_ID },
      });

      expect(res.statusCode).toBe(204);
      expect(db.membership.update).toHaveBeenCalledTimes(2);

      await instance.close();
    });
  });

  describe("audit log", () => {
    it.each([
      "DEVELOPER",
      "VIEWER",
    ] as const)("is hidden from a %s", async (role) => {
      actInTeam(role);
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/organization/audit-logs",
        headers: TEAM,
      });

      expect(res.statusCode).toBe(403);
      expect(db.auditLog.findMany).not.toHaveBeenCalled();
      expect(auditActions()).toEqual(["authz.denied"]);

      await instance.close();
    });

    const LOG_A = "019fce62-0000-7000-8000-00000000a003";
    const LOG_B = "019fce62-0000-7000-8000-00000000a002";
    const LOG_C = "019fce62-0000-7000-8000-00000000a001";

    const logRow = (id: string) => ({
      id,
      action: "org.updated",
      createdAt: new Date(),
      actor: null,
    });

    const rawSql = (call = 0) => {
      const [strings, ...values] = db.$queryRaw.mock.calls[call] as [
        TemplateStringsArray,
        ...unknown[],
      ];
      return Prisma.sql(strings, ...values);
    };

    beforeEach(() => {
      db.$queryRaw.mockReset();
      db.auditLog.findMany.mockReset();
    });

    it("pages an admin through the organization's entries only", async () => {
      actInTeam("ADMIN");
      db.$queryRaw.mockResolvedValue([
        { id: LOG_A, total: 3 },
        { id: LOG_B, total: 3 },
      ]);
      db.auditLog.findMany.mockResolvedValue([logRow(LOG_A), logRow(LOG_B)]);
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/organization/audit-logs?limit=2",
        headers: TEAM,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ total: 3, page: 1, limit: 2 });
      expect(res.json().items).toHaveLength(2);
      expect(rawSql().sql).toContain("l.organization_id = ?");
      expect(rawSql().values).toEqual([ORG_ID, 2, 0]);
      expect(db.auditLog.findMany.mock.calls[0][0]).toMatchObject({
        where: { organizationId: ORG_ID, id: { in: [LOG_A, LOG_B] } },
      });

      await instance.close();
    });

    it("skips earlier pages and still counts past the end", async () => {
      actInTeam("ADMIN");
      db.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ total: 3 }]);
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/organization/audit-logs?limit=2&page=3",
        headers: TEAM,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ items: [], total: 3, page: 3, limit: 2 });
      expect(rawSql().values).toEqual([ORG_ID, 2, 4]);
      expect(db.auditLog.findMany).not.toHaveBeenCalled();

      await instance.close();
    });

    it.each([
      ["from=2026-11-01", "l.created_at >=", new Date("2026-11-01T00:00:00Z")],
      ["to=2026-11-01", "l.created_at <", new Date("2026-11-02T00:00:00Z")],
      [
        "to=2026-11-01T12:00:00Z",
        "l.created_at <",
        new Date("2026-11-01T12:00:00Z"),
      ],
      ["action=wallet.removed", "l.action =", "wallet.removed"],
      ["actionPrefix=wallet.", "l.action LIKE", "wallet.%"],
      ["actionPrefix=a_b%25", "l.action LIKE", "a\\_b\\%%"],
      [`actorUserId=${OTHER_USER_ID}`, "l.actor_user_id =", OTHER_USER_ID],
      [`actorApiKeyId=${LOG_C}`, "l.actor_api_key_id =", LOG_C],
      ["targetType=wallet", "l.target_type =", "wallet"],
      ["targetId=abc", "l.target_id =", "abc"],
      ["q=0xABC", "l.metadata::text ILIKE", "%0xABC%"],
    ] as const)("filters on %s", async (query, clause, value) => {
      actInTeam("ADMIN");
      db.$queryRaw.mockResolvedValue([]);
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: `/me/organization/audit-logs?${query}`,
        headers: TEAM,
      });

      expect(res.statusCode).toBe(200);
      expect(rawSql().sql).toContain(clause);
      expect(rawSql().values).toContainEqual(value);
      expect(rawSql().values[0]).toBe(ORG_ID);

      await instance.close();
    });

    it("searches the action, the target and the metadata", async () => {
      actInTeam("ADMIN");
      db.$queryRaw.mockResolvedValue([]);
      const instance = await app();

      await instance.inject({
        method: "GET",
        url: "/me/organization/audit-logs?q=stripe",
        headers: TEAM,
      });

      expect(rawSql().sql).toMatch(
        /l\.action ILIKE \?\s+OR l\.target_id ILIKE \?\s+OR l\.metadata::text ILIKE/,
      );

      await instance.close();
    });

    it.each([
      "from=yesterday",
      "from=2026-02-30",
      "actorUserId=not-a-uuid",
      "from=2026-11-02&to=2026-11-01",
    ])("refuses %s", async (query) => {
      actInTeam("ADMIN");
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: `/me/organization/audit-logs?${query}`,
        headers: TEAM,
      });

      expect(res.statusCode).toBe(400);
      expect(db.$queryRaw).not.toHaveBeenCalled();

      await instance.close();
    });

    describe("export", () => {
      const exportRow = (over: Record<string, unknown> = {}) => ({
        id: LOG_A,
        created_at: new Date("2026-11-20T10:00:00Z"),
        action: "wallet.removed",
        actor_user_id: USER_ID,
        actor_name: '=HYPERLINK("http://evil")',
        actor_api_key_id: null,
        target_type: "wallet",
        target_id: "w1",
        ip: "127.0.0.1",
        metadata: { note: "a,b" },
        ...over,
      });

      it("exports the filtered log as an audited CSV attachment", async () => {
        actInTeam("ADMIN");
        db.$queryRaw.mockResolvedValue([exportRow()]);
        const instance = await app();

        const res = await instance.inject({
          method: "GET",
          url: "/me/organization/audit-logs/export.csv?actionPrefix=wallet.&from=2026-11-01",
          headers: TEAM,
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toContain("text/csv");
        expect(res.headers["content-disposition"]).toMatch(
          /^attachment; filename="audit-log-\d{4}-\d{2}-\d{2}\.csv"$/,
        );
        expect(res.headers["x-truncated"]).toBe("false");

        const lines = res.body.split("\r\n");
        expect(lines[0]).toBe(
          "id,created_at,action,actor_user_id,actor_name,actor_api_key_id,target_type,target_id,ip,metadata",
        );
        expect(lines[1]).toBe(
          `${LOG_A},2026-11-20T10:00:00.000Z,wallet.removed,${USER_ID},"'=HYPERLINK(""http://evil"")",,wallet,w1,127.0.0.1,"{""note"":""a,b""}"`,
        );
        expect(rawSql().values).toContain("wallet.%");

        const exported = db.auditLog.create.mock.calls
          .map((call) => call[0].data)
          .find((data) => data.action === "report.exported");
        expect(exported).toMatchObject({
          organizationId: ORG_ID,
          actorUserId: USER_ID,
          targetId: "audit_logs",
          metadata: {
            report: "audit_logs",
            filters: {
              actionPrefix: "wallet.",
              from: "2026-11-01T00:00:00.000Z",
              to: null,
            },
            rows: 1,
            truncated: false,
          },
        });

        await instance.close();
      });

      it("says when the export was cut short", async () => {
        actInTeam("OWNER");
        db.$queryRaw.mockImplementation(
          async (_strings: TemplateStringsArray, ...values: unknown[]) => {
            const take = values.at(-1) as number;
            return Array.from({ length: take }, (_, index) =>
              exportRow({ id: `${index}`.padStart(8, "0") }),
            );
          },
        );
        const instance = await app();

        const res = await instance.inject({
          method: "GET",
          url: "/me/organization/audit-logs/export.csv",
          headers: TEAM,
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers["x-truncated"]).toBe("true");
        expect(res.body.split("\r\n").filter(Boolean)).toHaveLength(50_001);

        await instance.close();
      });

      it.each([
        "FINANCE",
        "DEVELOPER",
        "VIEWER",
      ] as const)("is refused to a %s", async (role) => {
        actInTeam(role);
        const instance = await app();

        const res = await instance.inject({
          method: "GET",
          url: "/me/organization/audit-logs/export.csv",
          headers: TEAM,
        });

        expect(res.statusCode).toBe(403);
        expect(res.json()).toMatchObject({ permission: "audit.read" });
        expect(db.$queryRaw).not.toHaveBeenCalled();

        await instance.close();
      });
    });
  });

  describe("recent sign-in", () => {
    it("asks for a fresh sign-in before transferring ownership", async () => {
      actInTeam("OWNER");
      authenticateRequest.mockResolvedValue(signedIn([120, -1]));
      const instance = await app();

      const res = await instance.inject({
        method: "POST",
        url: "/me/organization/transfer",
        headers: TEAM,
        payload: { userId: OTHER_USER_ID },
      });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ error: "reauth_required" });
      expect(db.membership.update).not.toHaveBeenCalled();
      await instance.close();
    });

    it("asks for a fresh sign-in before deleting the organization", async () => {
      actInTeam("OWNER");
      authenticateRequest.mockResolvedValue(signedIn(null));
      const instance = await app();

      const res = await instance.inject({
        method: "DELETE",
        url: "/me/organization",
        headers: TEAM,
      });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ error: "reauth_required" });
      expect(db.organization.update).not.toHaveBeenCalled();
      await instance.close();
    });
  });

  describe("suspension", () => {
    const suspended = (userId: string, role: string) => ({
      ...memberRow(userId, role),
      source: "INVITATION",
      suspendedAt: new Date("2026-11-20T00:00:00Z"),
      customRole: null,
    });

    const suspend = async (userId: string, action = "suspend") => {
      const instance = await app();
      const res = await instance.inject({
        method: "POST",
        url: `/me/organization/members/${userId}/${action}`,
        headers: TEAM,
      });
      await instance.close();
      return res;
    };

    beforeEach(() => {
      db.$queryRaw.mockResolvedValue([{ user_id: USER_ID }]);
      db.cliSession.updateMany.mockResolvedValue({ count: 2 });
    });

    it("suspends a member, revokes their bound CLI sessions and audits it", async () => {
      actInTeam("ADMIN");
      db.membership.findUnique.mockResolvedValue(
        memberRow(OTHER_USER_ID, "DEVELOPER"),
      );
      db.membership.update.mockResolvedValue(
        suspended(OTHER_USER_ID, "DEVELOPER"),
      );

      const res = await suspend(OTHER_USER_ID);

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        userId: OTHER_USER_ID,
        suspendedAt: "2026-11-20T00:00:00.000Z",
        source: "INVITATION",
        customRole: null,
      });
      expect(db.membership.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { suspendedAt: expect.any(Date) },
        }),
      );
      expect(db.cliSession.updateMany).toHaveBeenCalledWith({
        where: {
          userId: OTHER_USER_ID,
          organizationId: ORG_ID,
          revokedAt: null,
        },
        data: { revokedAt: expect.any(Date) },
      });
      expect(auditActions()).toEqual(["member.suspended"]);
    });

    it("reactivates a suspended member without touching sessions", async () => {
      actInTeam("ADMIN");
      db.membership.findUnique.mockResolvedValue(
        suspended(OTHER_USER_ID, "DEVELOPER"),
      );
      db.membership.update.mockResolvedValue(
        memberRow(OTHER_USER_ID, "DEVELOPER"),
      );

      const res = await suspend(OTHER_USER_ID, "reactivate");

      expect(res.statusCode).toBe(200);
      expect(res.json().suspendedAt).toBeNull();
      expect(db.membership.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { suspendedAt: null } }),
      );
      expect(db.cliSession.updateMany).not.toHaveBeenCalled();
      expect(auditActions()).toEqual(["member.reactivated"]);
    });

    it("cannot target yourself", async () => {
      actInTeam("OWNER");

      const res = await suspend(USER_ID);

      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: "cannot_suspend_self" });
      expect(db.membership.update).not.toHaveBeenCalled();
    });

    it("cannot suspend the last active owner", async () => {
      actInTeam("OWNER");
      db.$queryRaw.mockResolvedValue([{ user_id: OTHER_USER_ID }]);
      db.membership.findUnique.mockResolvedValue(
        memberRow(OTHER_USER_ID, "OWNER"),
      );

      const res = await suspend(OTHER_USER_ID);

      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: "last_owner" });
      expect(db.membership.update).not.toHaveBeenCalled();
    });

    it("lets an owner suspend another owner while one stays active", async () => {
      actInTeam("OWNER");
      db.$queryRaw.mockResolvedValue([
        { user_id: USER_ID },
        { user_id: OTHER_USER_ID },
      ]);
      db.membership.findUnique.mockResolvedValue(
        memberRow(OTHER_USER_ID, "OWNER"),
      );
      db.membership.update.mockResolvedValue(suspended(OTHER_USER_ID, "OWNER"));

      expect((await suspend(OTHER_USER_ID)).statusCode).toBe(200);
    });

    it("forbids an admin from suspending an owner", async () => {
      actInTeam("ADMIN");
      db.membership.findUnique.mockResolvedValue(
        memberRow(OTHER_USER_ID, "OWNER"),
      );

      const res = await suspend(OTHER_USER_ID);

      expect(res.statusCode).toBe(403);
      expect(db.membership.update).not.toHaveBeenCalled();
    });

    it("is refused to a developer", async () => {
      actInTeam("DEVELOPER");

      const res = await suspend(OTHER_USER_ID);

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ permission: "members.manage" });
    });

    it("answers 404 for someone who is not a member", async () => {
      actInTeam("OWNER");
      db.membership.findUnique.mockResolvedValue(null);

      expect((await suspend(OTHER_USER_ID)).statusCode).toBe(404);
    });

    it("needs a recent sign-in", async () => {
      actInTeam("OWNER");
      authenticateRequest.mockResolvedValue(signedIn([60, -1]));

      const res = await suspend(OTHER_USER_ID);

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ error: "reauth_required" });
    });

    it("keeps a suspended member out of the organization", async () => {
      actAs(db, "ADMIN");
      db.membership.findFirst.mockResolvedValue({
        ...membershipRow("ADMIN", ORG_ID, false),
        suspendedAt: new Date(),
      });
      const instance = await app();

      const res = await instance.inject({
        method: "GET",
        url: "/me/organization/members",
        headers: TEAM,
      });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ error: "member_suspended" });
      expect(db.membership.findMany).not.toHaveBeenCalled();
      await instance.close();
    });
  });

  describe("session revocation", () => {
    const clerkUser = (address: string) => ({
      id: "user_other",
      primaryEmailAddressId: "email_1",
      emailAddresses: [
        {
          id: "email_1",
          emailAddress: address,
          verification: { status: "verified" },
        },
      ],
    });

    const revoke = async () => {
      const instance = await app();
      const res = await instance.inject({
        method: "POST",
        url: `/me/organization/members/${OTHER_USER_ID}/sessions/revoke`,
        headers: TEAM,
      });
      await instance.close();
      return res;
    };

    beforeEach(() => {
      actInTeam("ADMIN");
      db.membership.findUnique.mockResolvedValue({
        user: { clerkUserId: "user_other", email: "grace@acme.com" },
      });
      getSessionList.mockResolvedValue({
        data: [{ id: "sess_a" }, { id: "sess_b" }],
        totalCount: 2,
      });
      revokeSession.mockResolvedValue({});
      db.externalOperation.create.mockResolvedValue({ id: "op_1" });
      db.externalOperation.update.mockResolvedValue({ id: "op_1" });
    });

    const settledAs = () =>
      db.externalOperation.update.mock.calls.map(([arg]) => arg.data.status);

    it("records the Clerk call as pending before it starts and settles it after", async () => {
      getUser.mockResolvedValue(clerkUser("grace@acme.com"));
      db.organizationDomain.findFirst.mockResolvedValue({ id: "domain_1" });
      getSessionList.mockImplementation(async () => {
        expect(db.externalOperation.create).toHaveBeenCalledOnce();
        expect(db.externalOperation.update).not.toHaveBeenCalled();
        return { data: [{ id: "sess_a" }], totalCount: 1 };
      });

      expect((await revoke()).statusCode).toBe(200);
      expect(db.externalOperation.create.mock.calls[0][0].data).toEqual({
        organizationId: ORG_ID,
        actorUserId: USER_ID,
        kind: "clerk.sessions.revoke",
        targetType: "user",
        targetId: OTHER_USER_ID,
      });
      expect(settledAs()).toEqual(["SUCCEEDED"]);
    });

    it("leaves an ambiguous Clerk failure visible as UNKNOWN", async () => {
      getUser.mockResolvedValue(clerkUser("grace@acme.com"));
      db.organizationDomain.findFirst.mockResolvedValue({ id: "domain_1" });
      revokeSession
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new TypeError("fetch failed"));

      const res = await revoke();

      expect(res.statusCode).toBe(503);
      expect(settledAs()).toEqual(["UNKNOWN"]);
      expect(db.externalOperation.update.mock.calls[0][0].data).toMatchObject({
        error: "fetch failed",
      });
      expect(auditActions()).toEqual([]);
    });

    it("records a definitive Clerk refusal as FAILED", async () => {
      getUser.mockResolvedValue(clerkUser("grace@acme.com"));
      db.organizationDomain.findFirst.mockResolvedValue({ id: "domain_1" });
      revokeSession.mockRejectedValue(
        Object.assign(new Error("forbidden"), { status: 403, errors: [] }),
      );

      expect((await revoke()).statusCode).toBe(503);
      expect(settledAs()).toEqual(["FAILED"]);
    });

    it("does not call Clerk when the operation cannot be recorded", async () => {
      getUser.mockResolvedValue(clerkUser("grace@acme.com"));
      db.organizationDomain.findFirst.mockResolvedValue({ id: "domain_1" });
      db.externalOperation.create.mockRejectedValue(new Error("db down"));

      expect((await revoke()).statusCode).toBe(503);
      expect(getSessionList).not.toHaveBeenCalled();
      expect(revokeSession).not.toHaveBeenCalled();
    });

    it("revokes every Clerk session of a member on a verified domain", async () => {
      getUser.mockResolvedValue(clerkUser("grace@acme.com"));
      db.organizationDomain.findFirst.mockResolvedValue({ id: "domain_1" });

      const res = await revoke();

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ revoked: 2 });
      expect(db.organizationDomain.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: ORG_ID,
            domain: "acme.com",
            verifiedAt: { not: null },
          },
        }),
      );
      expect(getSessionList).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user_other", status: "active" }),
      );
      expect(revokeSession.mock.calls.map(([id]) => id)).toEqual([
        "sess_a",
        "sess_b",
      ]);
      expect(auditActions()).toEqual(["member.sessions_revoked"]);
    });

    it("refuses a member whose identity the organization does not manage", async () => {
      getUser.mockResolvedValue(clerkUser("grace@gmail.com"));
      db.organizationDomain.findFirst.mockResolvedValue(null);

      const res = await revoke();

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ error: "identity_not_managed" });
      expect(revokeSession).not.toHaveBeenCalled();
    });

    it("answers 404 for someone who is not a member", async () => {
      db.membership.findUnique.mockResolvedValue(null);

      expect((await revoke()).statusCode).toBe(404);
      expect(getSessionList).not.toHaveBeenCalled();
    });

    it("answers 503 when Clerk is unreachable", async () => {
      getUser.mockRejectedValue(new Error("down"));

      const res = await revoke();

      expect(res.statusCode).toBe(503);
      expect(revokeSession).not.toHaveBeenCalled();
    });

    it("needs a recent sign-in", async () => {
      authenticateRequest.mockResolvedValue(signedIn([60, -1]));

      const res = await revoke();

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ error: "reauth_required" });
      expect(getUser).not.toHaveBeenCalled();
    });
  });
});
