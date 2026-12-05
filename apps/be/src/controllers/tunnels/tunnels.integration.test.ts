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
import { cleanupTunnel, closeTunnel, sweepTunnels } from "./lifecycle";
import {
  activateTunnel,
  claimCleanup,
  findTunnel,
  finishCleanup,
  recordProviderIds,
  reserveTunnel,
  retryCleanupLater,
} from "./repository";

const { provider, probe } = vi.hoisted(() => ({
  provider: {
    reserveDomain: vi.fn(),
    createCredential: vi.fn(),
    findDomain: vi.fn(async (): Promise<string | null> => null),
    findCredentials: vi.fn(async (): Promise<string[]> => []),
    stopSessions: vi.fn(async () => ({ stillConnected: 0 })),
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
    expect(await finishCleanup(row.id, "stale", "FAILED", later)).toBe(
      "lost_claim",
    );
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
    expect(await findTunnel(row.id)).toMatchObject({
      status: "CLOSED",
      providerDomainId: null,
      nextCleanupAt: null,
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

    expect(provider.findDomain).toHaveBeenCalledWith(row.domain);
    expect(provider.revokeCredential).toHaveBeenCalledWith("cr_orphan");
    expect(provider.releaseDomain).toHaveBeenCalledWith("rd_orphan");
    expect((await findTunnel(row.id))?.status).toBe("EXPIRED");
  });
});
