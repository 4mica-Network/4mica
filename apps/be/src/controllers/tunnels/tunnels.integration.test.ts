import { randomUUID } from "node:crypto";
import { prisma } from "@4mica/db";
import { config } from "@config/index";
import { tunnelRoutes } from "@routes/tunnels";
import { hashSecret } from "@utils/secrets";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { initApp } from "@/server";
import {
  cleanupTunnel,
  closeTunnel,
  reconcileProvider,
  sweepTunnels,
} from "./lifecycle";
import {
  activateTunnel,
  beginClose,
  claimCleanup,
  dueToClose,
  extendLease,
  findTunnel,
  finishCleanup,
  finishedTunnels,
  recordProviderIds,
  requeueAbandonedCleanups,
  reserveTunnel,
  retryCleanupLater,
} from "./repository";

const { provider, probe } = vi.hoisted(() => ({
  provider: {
    reserveDomain: vi.fn(),
    createCredential: vi.fn(),
    findDomain: vi.fn(async (): Promise<string | null> => null),
    findCredentials: vi.fn(async (): Promise<string[]> => []),
    listOwned: vi.fn(
      async (): Promise<{
        credentials: { id: string; description: string }[];
        domains: { id: string; description: string }[];
      }> => ({ credentials: [], domains: [] }),
    ),
    stopSessions: vi.fn(async () => ({
      requested: 0,
      refused: 0,
      remaining: 0,
    })),
    revokeCredential: vi.fn(async () => {}),
    releaseDomain: vi.fn(async () => {}),
  },
  probe: vi.fn(async () => true),
}));

vi.mock("@services/tunnels/index", () => ({
  getTunnelProvider: () => provider,
}));
vi.mock("@utils/tunnel-probe", () => ({ probeTunnel: probe }));
vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(() => ({
    authenticateRequest: vi.fn(),
    users: { getUser: vi.fn() },
  })),
}));

const LOCAL = "http://localhost:3000";
const ownerIds: string[] = [];

const makeOwner = async (agents: number) => {
  const user = await prisma.user.create({
    data: { clerkUserId: `user_${randomUUID()}` },
  });
  ownerIds.push(user.id);
  const token = `4mica_cli_${randomUUID()}`;
  const session = await prisma.cliSession.create({
    data: {
      userId: user.id,
      kind: "DEVICE",
      name: "laptop",
      prefix: "4mica_cli_",
      last4: token.slice(-4),
      hashedToken: hashSecret(token),
      scopes: ["account:read", "tunnels:write"],
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  const slugs: string[] = [];
  for (let index = 0; index < agents; index += 1) {
    const slug = `agent-${index}`;
    await prisma.agent.create({
      data: {
        ownerId: user.id,
        environment: "SANDBOX",
        slug,
        name: slug,
        endpointUrl: LOCAL,
      },
    });
    slugs.push(slug);
  }
  return { user, session, token, slugs };
};

const pendingRow = async (
  owner: Awaited<ReturnType<typeof makeOwner>>,
  slug: string,
) => {
  const agent = await prisma.agent.findFirstOrThrow({
    where: { ownerId: owner.user.id, slug },
  });
  const label = randomUUID().slice(0, 12);
  const row = await reserveTunnel(
    {
      ownerId: owner.user.id,
      cliSessionId: owner.session.id,
      environment: "SANDBOX",
      agentId: agent.id,
      field: "ENDPOINT",
      domain: `${label}.ngrok.app`,
      tunnelUrl: `https://${label}.ngrok.app`,
      probeTokenHash: hashSecret("p".repeat(43)),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      expiresAt: new Date(Date.now() + 600_000),
    },
    10,
  );
  if (!row) throw new Error("quota");
  return { agent, row };
};

const waitUntilBlocked = async () => {
  for (let tries = 0; tries < 200; tries += 1) {
    const [{ blocked }] = await prisma.$queryRaw<{ blocked: number }[]>`
      SELECT count(*)::int AS blocked FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (blocked > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("nothing ever waited on the lock");
};

const holdRowLock = (
  agentId: string,
  data: { endpointUrl?: string; deletedAt?: Date },
) => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked: () => void = () => {};
  const isLocked = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const done = prisma.$transaction(
    async (tx) => {
      await tx.agent.update({ where: { id: agentId }, data });
      locked();
      await gate;
    },
    { timeout: 20_000 },
  );
  return { isLocked, release, done };
};

let app: FastifyInstance;

beforeAll(async () => {
  app = await initApp([{ plugin: tunnelRoutes }]);
});

afterAll(async () => {
  await app.close();
  await prisma.user.deleteMany({ where: { id: { in: ownerIds } } });
  await prisma.$disconnect();
});

beforeEach(() => {
  provider.revokeCredential.mockClear();
  provider.releaseDomain.mockClear();
  provider.stopSessions.mockClear();
  let next = 0;
  provider.reserveDomain.mockReset().mockImplementation(async (domain) => {
    next += 1;
    return { id: `rd_${next}_${domain}`, domain };
  });
  provider.createCredential.mockReset().mockImplementation(async (domain) => ({
    id: `cr_${domain}`,
    authtoken: "authtoken",
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("tunnel quota on a real database", () => {
  it("never lets concurrent requests past the quota, nor provisions the rejected ones", async () => {
    const owner = await makeOwner(10);

    const answers = await Promise.all(
      owner.slugs.map((agent) =>
        app.inject({
          method: "POST",
          url: "/v1/tunnels",
          headers: {
            authorization: `Bearer ${owner.token}`,
            "x-environment": "sandbox",
          },
          payload: { agent },
        }),
      ),
    );

    const codes = answers.map((answer) => answer.statusCode).sort();
    const max = config.tunnels.maxActive;
    expect(codes.filter((code) => code === 201)).toHaveLength(max);
    expect(codes.filter((code) => code === 429)).toHaveLength(10 - max);
    expect(provider.reserveDomain).toHaveBeenCalledTimes(max);
    expect(
      await prisma.tunnel.count({ where: { ownerId: owner.user.id } }),
    ).toBe(max);
  });

  it("does not make one owner wait on another's quota lock", async () => {
    const [first, second] = await Promise.all([makeOwner(1), makeOwner(1)]);
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(1953393664::int4, hashtext(${first.user.id}))`;
        await new Promise((resolve) => setTimeout(resolve, 1_500));
      },
      { timeout: 10_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 100));

    const started = Date.now();
    await pendingRow(second, "agent-0");
    expect(Date.now() - started).toBeLessThan(1_000);
    await holder;
  });
});

describe("activation compare-and-swap on a real database", () => {
  it("never overwrites an endpoint the user changed while activating", async () => {
    const owner = await makeOwner(1);
    const { agent, row } = await pendingRow(owner, "agent-0");
    const edit = holdRowLock(agent.id, {
      endpointUrl: "https://user-edit.example.com",
    });
    await edit.isLocked;

    const activation = activateTunnel(
      row,
      new Date(),
      new Date(Date.now() + 60_000),
    );
    await waitUntilBlocked();
    edit.release();
    await edit.done;

    expect(await activation).toEqual({ ok: false, reason: "target_changed" });
    const after = await prisma.agent.findUniqueOrThrow({
      where: { id: agent.id },
    });
    expect(after.endpointUrl).toBe("https://user-edit.example.com");
    expect((await findTunnel(row.id))?.status).toBe("PENDING");
  });

  it("refuses to activate onto a target deleted while activating", async () => {
    const owner = await makeOwner(1);
    const { agent, row } = await pendingRow(owner, "agent-0");
    const removal = holdRowLock(agent.id, { deletedAt: new Date() });
    await removal.isLocked;

    const activation = activateTunnel(
      row,
      new Date(),
      new Date(Date.now() + 60_000),
    );
    await waitUntilBlocked();
    removal.release();
    await removal.done;

    expect(await activation).toEqual({ ok: false, reason: "target_gone" });
    const after = await prisma.agent.findUniqueOrThrow({
      where: { id: agent.id },
    });
    expect(after.endpointUrl).toBe(LOCAL);
    expect((await findTunnel(row.id))?.status).toBe("PENDING");
  });

  it("swaps and restores when nothing races it, and keeps a later user edit on close", async () => {
    const owner = await makeOwner(2);
    const swapped = await pendingRow(owner, "agent-0");
    const activation = await activateTunnel(
      swapped.row,
      new Date(),
      new Date(Date.now() + 60_000),
    );
    expect(activation.ok).toBe(true);
    expect(
      (
        await prisma.agent.findUniqueOrThrow({
          where: { id: swapped.agent.id },
        })
      ).endpointUrl,
    ).toBe(swapped.row.tunnelUrl);
    await closeTunnel(swapped.row.id, "closed");
    expect(
      (
        await prisma.agent.findUniqueOrThrow({
          where: { id: swapped.agent.id },
        })
      ).endpointUrl,
    ).toBe(LOCAL);

    const edited = await pendingRow(owner, "agent-1");
    await activateTunnel(edited.row, new Date(), new Date(Date.now() + 60_000));
    await prisma.agent.update({
      where: { id: edited.agent.id },
      data: { endpointUrl: "https://changed-during.example.com" },
    });
    await closeTunnel(edited.row.id, "closed");
    expect(
      (await prisma.agent.findUniqueOrThrow({ where: { id: edited.agent.id } }))
        .endpointUrl,
    ).toBe("https://changed-during.example.com");
  });

  it("closes, not leaks, a tunnel closed while it was activating", async () => {
    const owner = await makeOwner(1);
    const { row } = await pendingRow(owner, "agent-0");

    const [activation, closing] = await Promise.all([
      activateTunnel(row, new Date(), new Date(Date.now() + 60_000)),
      closeTunnel(row.id, "closed"),
    ]);

    const final = await findTunnel(row.id);
    expect(closing).toBe("closing");
    expect(final?.status).toBe("CLOSED");
    const agent = await prisma.agent.findFirstOrThrow({
      where: { ownerId: owner.user.id },
    });
    expect(agent.endpointUrl).toBe(LOCAL);
    expect([true, false]).toContain(activation.ok);
  });
});

describe("cleanup claims on a real database", () => {
  it("lets exactly one of many concurrent workers claim a cleanup", async () => {
    const owner = await makeOwner(1);
    const { row } = await pendingRow(owner, "agent-0");
    await prisma.tunnel.update({
      where: { id: row.id },
      data: { status: "CLOSING", nextCleanupAt: new Date(Date.now() - 1) },
    });

    const now = new Date();
    const claims = await Promise.all(
      Array.from({ length: 8 }, () =>
        claimCleanup(
          row.id,
          randomUUID(),
          now,
          new Date(now.getTime() + 60_000),
        ),
      ),
    );

    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it("ignores a stale worker's writes once its claim was taken over", async () => {
    const owner = await makeOwner(1);
    const { row } = await pendingRow(owner, "agent-0");
    await prisma.tunnel.update({
      where: { id: row.id },
      data: {
        status: "CLOSING",
        closeReason: "closed",
        nextCleanupAt: new Date(Date.now() - 1),
        provisionedAt: new Date(),
      },
    });
    const now = new Date();
    expect(
      await claimCleanup(row.id, "stale", now, new Date(now.getTime() + 1)),
    ).toBe(true);
    const later = new Date(now.getTime() + 10);
    expect(await cleanupTunnel(row.id, later)).toBe(true);

    expect(await retryCleanupLater(row.id, "stale", 5, later, "late")).toBe(
      false,
    );
    expect(
      await finishCleanup(row.id, "stale", "FAILED", later, {
        recheckAt: null,
        settled: false,
      }),
    ).toBe("lost_claim");
    const final = await findTunnel(row.id);
    expect(final).toMatchObject({ status: "CLOSED", cleanupAttempts: 0 });
  });
});

describe("provisioning and closing on a real database", () => {
  it("requeues and releases a domain recorded after the tunnel finished closing", async () => {
    const owner = await makeOwner(1);
    const { row } = await pendingRow(owner, "agent-0");
    await closeTunnel(row.id, "session_revoked");
    expect((await findTunnel(row.id))?.status).toBe("CLOSED");

    const status = await recordProviderIds(
      row.id,
      { providerDomainId: "rd_late" },
      new Date(),
    );
    expect(status).toBe("CLOSED");
    expect((await findTunnel(row.id))?.nextCleanupAt).toBeInstanceOf(Date);

    await sweepTunnels(new Date(Date.now() + 1_000));

    expect(provider.releaseDomain).toHaveBeenCalledWith("rd_late");
    const released = await findTunnel(row.id);
    expect(released).toMatchObject({
      status: "CLOSED",
      providerDomainId: null,
      provisionSettledAt: null,
    });
    expect(released?.nextCleanupAt).toBeInstanceOf(Date);

    await sweepTunnels(new Date(row.createdAt.getTime() + 16 * 60_000));
    expect(await findTunnel(row.id)).toMatchObject({
      status: "CLOSED",
      nextCleanupAt: null,
      provisionSettledAt: expect.any(Date),
    });
  });

  it("after a restart, finds and releases what a crashed provisioning never recorded", async () => {
    const owner = await makeOwner(1);
    const { row } = await pendingRow(owner, "agent-0");
    await prisma.tunnel.update({
      where: { id: row.id },
      data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
    });
    provider.findCredentials.mockResolvedValueOnce(["cr_orphan"]);
    provider.findDomain.mockResolvedValueOnce("rd_orphan");

    await sweepTunnels();
    expect(await findTunnel(row.id)).toMatchObject({
      providerCredentialId: "cr_orphan",
      providerDomainId: "rd_orphan",
    });
    await sweepTunnels(new Date(Date.now() + 1_000));

    expect(provider.findDomain).toHaveBeenCalledWith(row.domain);
    expect(provider.revokeCredential).toHaveBeenCalledWith("cr_orphan");
    expect(provider.releaseDomain).toHaveBeenCalledWith("rd_orphan");
    expect((await findTunnel(row.id))?.status).toBe("EXPIRED");
  });
});

describe("quota for outstanding provider resources on a real database", () => {
  const reserve = (
    owner: Awaited<ReturnType<typeof makeOwner>>,
    agentId: string,
  ) => {
    const label = randomUUID().slice(0, 12);
    return reserveTunnel(
      {
        ownerId: owner.user.id,
        cliSessionId: owner.session.id,
        environment: "SANDBOX",
        agentId,
        field: "ENDPOINT",
        domain: `${label}.ngrok.app`,
        tunnelUrl: `https://${label}.ngrok.app`,
        probeTokenHash: hashSecret("p".repeat(43)),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        expiresAt: new Date(Date.now() + 600_000),
      },
      2,
    );
  };

  it("counts abandoned tunnels that still owe ngrok, frees them once reconciled, and never counts cleaned ones", async () => {
    const owner = await makeOwner(4);
    const agents = await prisma.agent.findMany({
      where: { ownerId: owner.user.id },
      orderBy: { slug: "asc" },
    });
    const owing = await reserve(owner, agents[0].id);
    const cleaned = await reserve(owner, agents[1].id);
    await prisma.tunnel.update({
      where: { id: owing?.id },
      data: {
        status: "FAILED",
        providerCredentialId: "cr_owed",
        cleanupAbandonedAt: new Date(),
        provisionedAt: new Date(),
      },
    });
    await prisma.tunnel.update({
      where: { id: cleaned?.id },
      data: { status: "FAILED", provisionedAt: new Date() },
    });

    expect(await reserve(owner, agents[2].id)).not.toBeNull();
    expect(await reserve(owner, agents[3].id)).toBeNull();

    await requeueAbandonedCleanups(new Date(), [owing?.id as string]);
    expect(await cleanupTunnel(owing?.id as string)).toBe(true);
    expect(provider.revokeCredential).toHaveBeenCalledWith("cr_owed");
    expect(await reserve(owner, agents[3].id)).not.toBeNull();
  });

  it("holds the outstanding-resource quota under concurrent requests", async () => {
    const owner = await makeOwner(8);
    const agents = await prisma.agent.findMany({
      where: { ownerId: owner.user.id },
    });
    const abandoned = await reserve(owner, agents[0].id);
    await prisma.tunnel.update({
      where: { id: abandoned?.id },
      data: {
        status: "FAILED",
        providerDomainId: "rd_owed",
        cleanupAbandonedAt: new Date(),
      },
    });

    const results = await Promise.all(
      agents.slice(1).map((agent) => reserve(owner, agent.id)),
    );

    expect(results.filter(Boolean)).toHaveLength(1);
  });
});

describe("expiry decided on current state on a real database", () => {
  const active = async () => {
    const owner = await makeOwner(1);
    const { row } = await pendingRow(owner, "agent-0");
    const activated = await activateTunnel(
      row,
      new Date(),
      new Date(Date.now() + 60_000),
    );
    expect(activated.ok).toBe(true);
    return { owner, row };
  };

  it("does not expire a lease renewed after the sweep picked the tunnel", async () => {
    const { owner, row } = await active();
    const skewed = new Date(Date.now() + 61_000);
    expect((await dueToClose(skewed, 1_000)).map((due) => due.id)).toContain(
      row.id,
    );

    expect(
      await extendLease(
        row.id,
        owner.user.id,
        owner.session.id,
        new Date(),
        new Date(Date.now() + 120_000),
      ),
    ).toBe(true);

    expect(await beginClose(row.id, "if_due", new Date())).toBe("still_live");
    expect((await findTunnel(row.id))?.status).toBe("ACTIVE");
  });

  it("still enforces the absolute expiry however recently the lease was renewed", async () => {
    const { row } = await active();
    await prisma.tunnel.update({
      where: { id: row.id },
      data: {
        leaseExpiresAt: new Date(Date.now() + 60_000),
        expiresAt: new Date(Date.now() - 1),
      },
    });

    expect(await beginClose(row.id, "if_due", new Date())).toBe("closing");
    expect((await findTunnel(row.id))?.closeReason).toBe("expired");
  });

  it("closes on an explicit request whatever the lease says", async () => {
    const { row } = await active();

    expect(await beginClose(row.id, "closed", new Date())).toBe("closing");
  });

  it("reaches one consistent state when a heartbeat and an expiry race", async () => {
    for (let round = 0; round < 10; round += 1) {
      const { owner, row } = await active();
      await prisma.tunnel.update({
        where: { id: row.id },
        data: { leaseExpiresAt: new Date(Date.now() + 200) },
      });
      await new Promise((resolve) =>
        setTimeout(resolve, 150 + (round % 3) * 30),
      );

      const [renewed, closed] = await Promise.all([
        extendLease(
          row.id,
          owner.user.id,
          owner.session.id,
          new Date(),
          new Date(Date.now() + 60_000),
        ),
        beginClose(row.id, "if_due", new Date()),
      ]);

      const final = await findTunnel(row.id);
      if (closed === "closing") {
        expect(renewed).toBe(false);
        expect(final?.status).not.toBe("ACTIVE");
      } else {
        expect(closed).toBe("still_live");
        expect(final?.status).toBe("ACTIVE");
        expect(final?.leaseExpiresAt.getTime()).toBeGreaterThan(Date.now());
      }
    }
  });
});

describe("one live tunnel per target on a real database", () => {
  it("frees the target once the old tunnel is restored, and still refuses two live ones", async () => {
    const owner = await makeOwner(1);
    const first = await pendingRow(owner, "agent-0");
    await expect(pendingRow(owner, "agent-0")).rejects.toMatchObject({
      code: "P2002",
    });

    await prisma.tunnel.update({
      where: { id: first.row.id },
      data: { status: "CLOSING", providerCredentialId: "cr_still_owed" },
    });

    const second = await pendingRow(owner, "agent-0");
    expect(second.row.status).toBe("PENDING");
  });
});

describe("orphan reconciliation on a real database", () => {
  it("treats only fully finished, settled tunnels closed long enough ago as owning nothing", async () => {
    const owner = await makeOwner(6);
    const rows = await Promise.all(
      owner.slugs.map(async (slug) => (await pendingRow(owner, slug)).row),
    );
    const longAgo = new Date(Date.now() - 60 * 60_000);
    const finished = {
      status: "CLOSED" as const,
      closedAt: longAgo,
      provisionedAt: longAgo,
    };
    await prisma.tunnel.update({ where: { id: rows[0].id }, data: finished });
    await prisma.tunnel.update({
      where: { id: rows[1].id },
      data: { ...finished, closedAt: new Date() },
    });
    await prisma.tunnel.update({
      where: { id: rows[2].id },
      data: { ...finished, providerCredentialId: "cr_owed" },
    });
    await prisma.tunnel.update({
      where: { id: rows[3].id },
      data: { ...finished, provisionedAt: null },
    });
    await prisma.tunnel.update({
      where: { id: rows[4].id },
      data: {
        ...finished,
        provisionedAt: null,
        provisionSettledAt: longAgo,
      },
    });

    const found = await finishedTunnels(
      [...rows.map((row) => row.id), randomUUID()],
      new Date(Date.now() - 15 * 60_000),
    );

    expect(found).toEqual(new Set([rows[0].id, rows[4].id]));
  });
});

describe("reconciling orphans through cleanup on a real database", () => {
  const finishTunnel = async (id: string) =>
    prisma.tunnel.update({
      where: { id },
      data: {
        status: "CLOSED",
        closeReason: "closed",
        closedAt: new Date(Date.now() - 60 * 60_000),
        provisionedAt: new Date(Date.now() - 61 * 60_000),
      },
    });
  const reserveOne = (
    owner: Awaited<ReturnType<typeof makeOwner>>,
    agentId: string,
  ) => {
    const label = randomUUID().slice(0, 12);
    return reserveTunnel(
      {
        ownerId: owner.user.id,
        cliSessionId: owner.session.id,
        environment: "SANDBOX",
        agentId,
        field: "ENDPOINT",
        domain: `${label}.ngrok.app`,
        tunnelUrl: `https://${label}.ngrok.app`,
        probeTokenHash: hashSecret("p".repeat(43)),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        expiresAt: new Date(Date.now() + 600_000),
      },
      1,
    );
  };

  it("adopts each orphan once when reconcile runs concurrently, and never over an outstanding obligation", async () => {
    const owner = await makeOwner(2);
    const { row } = await pendingRow(owner, "agent-0");
    const owing = (await pendingRow(owner, "agent-1")).row;
    await finishTunnel(row.id);
    await finishTunnel(owing.id);
    await prisma.tunnel.update({
      where: { id: owing.id },
      data: { providerCredentialId: "cr_already_owed" },
    });
    provider.listOwned.mockResolvedValue({
      credentials: [
        { id: "cr_adopted", description: `4mica tunnel ${row.id}` },
        { id: "cr_other", description: `4mica tunnel ${owing.id}` },
      ],
      domains: [{ id: "rd_adopted", description: `4mica tunnel ${row.id}` }],
    });

    const reports = await Promise.all(
      Array.from({ length: 4 }, () => reconcileProvider({ apply: true })),
    );

    expect(
      reports.reduce((sum, report) => sum + (report?.queued ?? 0), 0),
    ).toBe(2);
    expect(await findTunnel(row.id)).toMatchObject({
      providerCredentialId: "cr_adopted",
      providerDomainId: "rd_adopted",
    });
    expect((await findTunnel(row.id))?.nextCleanupAt).toBeInstanceOf(Date);
    expect((await findTunnel(owing.id))?.providerCredentialId).toBe(
      "cr_already_owed",
    );
    expect(provider.revokeCredential).not.toHaveBeenCalledWith("cr_adopted");
    expect(provider.revokeCredential).not.toHaveBeenCalledWith("cr_other");
  });

  it("keeps an adopted credential and its quota through a failed stop and a restart, and frees both only after cleanup succeeds", async () => {
    const owner = await makeOwner(2);
    const agents = await prisma.agent.findMany({
      where: { ownerId: owner.user.id },
      orderBy: { slug: "asc" },
    });
    const { row } = await pendingRow(owner, "agent-0");
    await finishTunnel(row.id);
    expect(await reserveOne(owner, agents[1].id)).not.toBeNull();
    await prisma.tunnel.deleteMany({
      where: { ownerId: owner.user.id, id: { not: row.id } },
    });

    provider.listOwned.mockResolvedValue({
      credentials: [
        { id: "cr_adopted", description: `4mica tunnel ${row.id}` },
      ],
      domains: [],
    });
    expect(await reconcileProvider({ apply: true })).toMatchObject({
      queued: 1,
    });
    expect(await reserveOne(owner, agents[1].id)).toBeNull();

    provider.stopSessions.mockRejectedValueOnce(new Error("ngrok 503"));
    expect(await cleanupTunnel(row.id, new Date(Date.now() + 1_000))).toBe(
      false,
    );
    expect(provider.revokeCredential).toHaveBeenCalledWith("cr_adopted");
    expect(await findTunnel(row.id)).toMatchObject({
      providerCredentialId: "cr_adopted",
      cleanupAttempts: 1,
    });
    expect(await reserveOne(owner, agents[1].id)).toBeNull();

    provider.listOwned.mockResolvedValue({ credentials: [], domains: [] });
    provider.findCredentials.mockResolvedValue([]);
    expect(await cleanupTunnel(row.id, new Date(Date.now() + 2 * 60_000))).toBe(
      true,
    );

    expect(provider.stopSessions).toHaveBeenLastCalledWith("cr_adopted");
    expect(await findTunnel(row.id)).toMatchObject({
      status: "CLOSED",
      providerCredentialId: null,
      nextCleanupAt: null,
    });
    expect(await reserveOne(owner, agents[1].id)).not.toBeNull();
  });
});
