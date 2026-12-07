import { prisma } from "@4mica/db";
import { clearUserCache } from "@auth/user-store";
import { tunnelRoutes } from "@routes/tunnels";
import { TunnelProviderError } from "@services/tunnels/provider";
import { hashSecret } from "@utils/secrets";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initApp } from "@/server";
import {
  cleanupTunnel,
  closeTunnelsWhere,
  MAX_CLEANUP_ATTEMPTS,
  reconcileProvider,
  sweepTunnels,
} from "./lifecycle";
import { requeueAbandonedCleanups } from "./repository";

type Row = Record<string, unknown>;

const { db, provider, probe } = vi.hoisted(() => ({
  db: {
    users: [] as Row[],
    cliSessions: [] as Row[],
    agents: [] as Row[],
    listings: [] as Row[],
    tunnels: [] as Row[],
  },
  provider: {
    current: null as null | {
      reserveDomain: ReturnType<typeof vi.fn>;
      createCredential: ReturnType<typeof vi.fn>;
      findDomain: ReturnType<typeof vi.fn>;
      findCredentials: ReturnType<typeof vi.fn>;
      listOwned: ReturnType<typeof vi.fn>;
      stopSessions: ReturnType<typeof vi.fn>;
      revokeCredential: ReturnType<typeof vi.fn>;
      releaseDomain: ReturnType<typeof vi.fn>;
    },
  },
  probe: vi.fn(),
}));

vi.mock("@services/tunnels/index", () => ({
  getTunnelProvider: () => provider.current,
}));

vi.mock("@utils/tunnel-probe", () => ({ probeTunnel: probe }));

vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(() => ({
    authenticateRequest: vi.fn(),
    users: { getUser: vi.fn() },
  })),
}));

vi.mock("@4mica/db", () => {
  const LIVE = ["PENDING", "ACTIVE"];

  const relations: Record<string, () => Row[]> = {
    cliSession: () => db.cliSessions,
    agent: () => db.agents,
    listing: () => db.listings,
    user: () => db.users,
  };
  const foreignKey: Record<string, string> = {
    cliSession: "cliSessionId",
    agent: "agentId",
    listing: "listingId",
    user: "userId",
  };

  const related = (row: Row, name: string): Row | null => {
    const key = row[foreignKey[name]];
    return relations[name]().find((candidate) => candidate.id === key) ?? null;
  };

  const compare = (actual: unknown, filter: unknown): boolean => {
    if (
      filter === null ||
      typeof filter !== "object" ||
      filter instanceof Date
    ) {
      return actual instanceof Date && filter instanceof Date
        ? actual.getTime() === filter.getTime()
        : actual === filter;
    }
    const f = filter as Record<string, unknown>;
    const time = (value: unknown) =>
      value instanceof Date ? value.getTime() : (value as number);
    if ("in" in f && !(f.in as unknown[]).includes(actual)) return false;
    if ("not" in f && compare(actual, f.not)) return false;
    if ("gt" in f && !(actual != null && time(actual) > time(f.gt)))
      return false;
    if ("lt" in f && !(actual != null && time(actual) < time(f.lt)))
      return false;
    if ("lte" in f && !(actual != null && time(actual) <= time(f.lte)))
      return false;
    return true;
  };

  const matches = (row: Row, where: Row = {}): boolean =>
    Object.entries(where).every(([key, expected]) => {
      if (key === "OR") {
        return (expected as Row[]).some((branch) => matches(row, branch));
      }
      if (key === "NOT") {
        const list = Array.isArray(expected) ? expected : [expected];
        return !(list as Row[]).some((branch) => matches(row, branch));
      }
      if (key in relations) {
        const target = related(row, key);
        const inner = (expected as Row).is ?? expected;
        return target !== null && matches(target, inner as Row);
      }
      return compare(row[key], expected);
    });

  const project = (row: Row, select?: Row): Row => {
    if (!select) return { ...row };
    const out: Row = {};
    for (const [key, value] of Object.entries(select)) {
      if (key in relations) {
        const target = related(row, key);
        out[key] = target
          ? project(target, (value as { select?: Row }).select)
          : null;
      } else {
        out[key] = row[key];
      }
    }
    return out;
  };

  const violation = () => Object.assign(new Error("unique"), { code: "P2002" });

  const checkTunnels = (rows: Row[]) => {
    const live = rows.filter((row) => LIVE.includes(row.status as string));
    const seen = new Set<string>();
    for (const row of live) {
      const key = `${row.agentId ?? ""}|${row.listingId ?? ""}|${row.field}`;
      if (seen.has(key)) throw violation();
      seen.add(key);
    }
    if (new Set(rows.map((row) => row.domain)).size !== rows.length) {
      throw violation();
    }
    for (const row of rows) {
      if (row.environment !== "SANDBOX") {
        throw new Error("tunnels_sandbox_only");
      }
    }
  };

  const table = (
    rows: () => Row[],
    defaults: () => Row = () => ({}),
    check: (rows: Row[]) => void = () => {},
  ) => ({
    create: vi.fn(async ({ data, select }: { data: Row; select?: Row }) => {
      const row = {
        id: `id_${Math.random().toString(36).slice(2, 10)}`,
        createdAt: new Date(),
        ...defaults(),
        ...data,
      };
      check([...rows(), row]);
      rows().push(row);
      return project(row, select);
    }),
    findUnique: vi.fn(
      async ({ where, select }: { where: Row; select?: Row }) => {
        const row = rows().find((candidate) => matches(candidate, where));
        return row ? project(row, select) : null;
      },
    ),
    findUniqueOrThrow: vi.fn(
      async ({ where, select }: { where: Row; select?: Row }) => {
        const row = rows().find((candidate) => matches(candidate, where));
        if (!row) throw new Error("not found");
        return project(row, select);
      },
    ),
    findFirst: vi.fn(
      async ({ where, select }: { where: Row; select?: Row }) => {
        const row = rows().find((candidate) => matches(candidate, where));
        return row ? project(row, select) : null;
      },
    ),
    findMany: vi.fn(
      async ({
        where,
        select,
        take,
      }: {
        where?: Row;
        select?: Row;
        take?: number;
      }) =>
        rows()
          .filter((row) => matches(row, where))
          .slice(0, take ?? Number.POSITIVE_INFINITY)
          .map((row) => project(row, select)),
    ),
    count: vi.fn(
      async ({ where }: { where?: Row }) =>
        rows().filter((row) => matches(row, where)).length,
    ),
    update: vi.fn(
      async ({
        where,
        data,
        select,
      }: {
        where: Row;
        data: Row;
        select?: Row;
      }) => {
        const row = rows().find((candidate) => matches(candidate, where));
        if (!row) throw new Error("not found");
        const next = rows().map((r) => (r === row ? { ...r, ...data } : r));
        check(next);
        Object.assign(row, data);
        return project(row, select);
      },
    ),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hit = rows().filter((row) => matches(row, where));
      const next = rows().map((r) => (hit.includes(r) ? { ...r, ...data } : r));
      check(next);
      for (const row of hit) Object.assign(row, data);
      return { count: hit.length };
    }),
  });

  const cliSession = table(() => db.cliSessions);
  const findSession = cliSession.findUnique;
  cliSession.findUnique = vi.fn(async (args: { where: Row; select?: Row }) => {
    const row = db.cliSessions.find((candidate) =>
      matches(candidate, args.where),
    );
    if (!row) return null;
    const user = db.users.find((candidate) => candidate.id === row.userId);
    return { ...(await findSession({ where: args.where })), user };
  });

  const prisma = {
    cliSession,
    agent: table(() => db.agents),
    apiListing: table(() => db.listings),
    tunnel: table(
      () => db.tunnels,
      () => ({
        status: "PENDING",
        previousValue: null,
        providerCredentialId: null,
        providerDomainId: null,
        activatedAt: null,
        closedAt: null,
        closeReason: null,
        cleanupAttempts: 0,
        nextCleanupAt: null,
        cleanupClaim: null,
        cleanupAbandonedAt: null,
        provisionedAt: null,
        provisionSettledAt: null,
        lastError: null,
        agentId: null,
        listingId: null,
      }),
      checkTunnels,
    ),
    user: {
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async () => null),
    },
    $executeRaw: vi.fn(async () => 1),
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) => {
      const snapshot = structuredClone(db);
      try {
        return await run(prisma);
      } catch (error) {
        Object.assign(db, snapshot);
        throw error;
      }
    }),
  };

  return { prisma, disconnect: vi.fn(async () => {}) };
});

const OWNER = "019fce62-0000-7000-8000-000000000001";
const TOKEN = "4mica_cli_laptop";
const OTHER_TOKEN = "4mica_cli_desktop";
const SANDBOX_AGENT = "agent-sandbox";
const PRODUCTION_AGENT = "agent-production";
const LOCAL = "http://localhost:3000";
const LIVE = "https://atlas.example.com";

const session = (id: string, token: string, scopes: string[]) => ({
  id,
  userId: OWNER,
  hashedToken: hashSecret(token),
  kind: "DEVICE",
  name: id,
  scopes,
  revokedAt: null as Date | null,
  expiresAt: new Date(Date.now() + 86_400_000),
  lastUsedAt: null,
  createdAt: new Date(),
});

const fakeProvider = () => ({
  reserveDomain: vi.fn(async (domain: string) => ({
    id: `rd_${domain}`,
    domain,
  })),
  createCredential: vi.fn(async (domain: string) => ({
    id: `cr_${domain}`,
    authtoken: "ngrok-authtoken",
  })),
  findDomain: vi.fn(async () => null),
  findCredentials: vi.fn(async () => []),
  listOwned: vi.fn(async () => ({ credentials: [], domains: [] })),
  stopSessions: vi.fn(async () => ({ requested: 0, refused: 0, remaining: 0 })),
  revokeCredential: vi.fn(async () => {}),
  releaseDomain: vi.fn(async () => {}),
});

let app: FastifyInstance;

const call = (
  method: "GET" | "POST" | "DELETE",
  url: string,
  {
    payload,
    environment = "sandbox",
    token = TOKEN,
  }: {
    payload?: Record<string, unknown>;
    environment?: string | null;
    token?: string;
  } = {},
) =>
  app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(environment ? { "x-environment": environment } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });

const open = async (payload: Record<string, unknown> = { agent: "atlas" }) =>
  call("POST", "/v1/tunnels", { payload });

const activate = (id: string, probeToken: string) =>
  call("POST", `/v1/tunnels/${id}/activate`, { payload: { probeToken } });

const agentRow = (id: string) =>
  db.agents.find((agent) => agent.id === id) as Row;

const tunnelRow = (id: string) =>
  db.tunnels.find((tunnel) => tunnel.id === id) as Row;

const openAndActivate = async () => {
  const opened = (await open()).json();
  const activated = await activate(opened.id, opened.probeToken);
  expect(activated.statusCode).toBe(200);
  return opened as { id: string; url: string; probeToken: string };
};

beforeEach(async () => {
  db.users.length = 0;
  db.cliSessions.length = 0;
  db.agents.length = 0;
  db.listings.length = 0;
  db.tunnels.length = 0;
  db.users.push({
    id: OWNER,
    clerkUserId: "user_1",
    email: "ada@example.com",
    name: "Ada",
    avatarUrl: null,
    banned: false,
    locked: false,
    deletedAt: null,
  });
  db.cliSessions.push(
    session("session-laptop", TOKEN, ["account:read", "tunnels:write"]),
    session("session-desktop", OTHER_TOKEN, ["account:read", "tunnels:write"]),
  );
  db.agents.push(
    {
      id: SANDBOX_AGENT,
      ownerId: OWNER,
      environment: "SANDBOX",
      slug: "atlas",
      endpointUrl: LOCAL,
      x402Endpoint: null,
      deletedAt: null,
    },
    {
      id: PRODUCTION_AGENT,
      ownerId: OWNER,
      environment: "PRODUCTION",
      slug: "atlas",
      endpointUrl: LIVE,
      x402Endpoint: null,
      deletedAt: null,
    },
    {
      id: "agent-live-only",
      ownerId: OWNER,
      environment: "PRODUCTION",
      slug: "live-only",
      endpointUrl: LIVE,
      x402Endpoint: null,
      deletedAt: null,
    },
  );
  provider.current = fakeProvider();
  probe.mockReset().mockResolvedValue(true);
  clearUserCache();
  app = await initApp([{ plugin: tunnelRoutes }]);
});

afterEach(async () => {
  await app.close();
  expect(agentRow(PRODUCTION_AGENT).endpointUrl).toBe(LIVE);
});

describe("opening a tunnel", () => {
  it("refuses production, whatever the CLI says", async () => {
    const res = await open();
    const asked = await call("POST", "/v1/tunnels", {
      payload: { agent: "atlas" },
      environment: "production",
    });
    const unsaid = await call("POST", "/v1/tunnels", {
      payload: { agent: "atlas" },
      environment: null,
    });

    expect(res.statusCode).toBe(201);
    for (const refused of [asked, unsaid]) {
      expect(refused.statusCode).toBe(422);
      expect(refused.json()).toMatchObject({
        error: "tunnel_environment_not_supported",
        message: "Tunneling is only available in the Sandbox environment.",
      });
    }
    expect(provider.current?.reserveDomain).toHaveBeenCalledTimes(1);
  });

  it("only finds sandbox targets, never a production slug", async () => {
    const res = await open({ agent: "live-only" });

    expect(res.statusCode).toBe(404);
    expect(db.tunnels).toEqual([]);
  });

  it("opens a pending tunnel without touching the endpoint", async () => {
    const res = await open();

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({
      status: "PENDING",
      authtoken: "ngrok-authtoken",
      url: expect.stringMatching(/^https:\/\/t[0-9a-f]{20}\.ngrok\.app$/),
    });
    expect(tunnelRow(body.id)).toMatchObject({
      cliSessionId: "session-laptop",
      environment: "SANDBOX",
      agentId: SANDBOX_AGENT,
      field: "ENDPOINT",
    });
    expect(tunnelRow(body.id).probeTokenHash).toBe(hashSecret(body.probeToken));
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
  });

  it("leaves the endpoint alone when provisioning fails", async () => {
    provider.current?.reserveDomain.mockRejectedValueOnce(
      new Error("ngrok down"),
    );

    const res = await open();

    expect(res.statusCode).toBe(502);
    expect(db.tunnels[0]).toMatchObject({
      status: "FAILED",
      closeReason: "provision_failed",
    });
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
  });

  it("allows one live tunnel per endpoint field", async () => {
    const first = await open();
    const second = await open();
    const x402 = await open({ agent: "atlas", field: "X402_ENDPOINT" });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe("tunnel_already_active");
    expect(x402.statusCode).toBe(201);
    expect(provider.current?.reserveDomain).toHaveBeenCalledTimes(2);
  });

  it("holds each account to its tunnel quota", async () => {
    for (let index = 0; index < 3; index += 1) {
      db.agents.push({
        id: `agent-${index}`,
        ownerId: OWNER,
        environment: "SANDBOX",
        slug: `agent-${index}`,
        endpointUrl: null,
        x402Endpoint: null,
        deletedAt: null,
      });
      expect((await open({ agent: `agent-${index}` })).statusCode).toBe(201);
    }

    const over = await open();

    expect(over.statusCode).toBe(429);
    expect(over.json().error).toBe("tunnel_quota_exceeded");
  });

  it("says so when tunnels are not enabled", async () => {
    provider.current = null;

    expect((await open()).statusCode).toBe(503);
  });

  it("needs the tunnels:write scope", async () => {
    db.cliSessions[0].scopes = ["account:read"];

    const res = await open();

    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("insufficient_scope");
  });
});

describe("activating", () => {
  it("swaps the sandbox endpoint only once the tunnel answers", async () => {
    probe.mockResolvedValueOnce(false);
    const opened = (await open()).json();

    const unreachable = await activate(opened.id, opened.probeToken);
    expect(unreachable.statusCode).toBe(409);
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);

    const ready = await activate(opened.id, opened.probeToken);
    expect(ready.statusCode).toBe(200);
    expect(ready.json().status).toBe("ACTIVE");
    expect(probe).toHaveBeenLastCalledWith(opened.url, opened.probeToken);
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(opened.url);
    expect(tunnelRow(opened.id).previousValue).toBe(LOCAL);
  });

  it("refuses a probe token that is not this tunnel's", async () => {
    const opened = (await open()).json();

    const res = await activate(opened.id, "x".repeat(43));

    expect(res.statusCode).toBe(400);
    expect(probe).not.toHaveBeenCalled();
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
  });

  it("cannot revive an expired tunnel", async () => {
    const opened = (await open()).json();
    tunnelRow(opened.id).leaseExpiresAt = new Date(Date.now() - 1000);

    const res = await activate(opened.id, opened.probeToken);

    expect(res.statusCode).toBe(410);
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
  });

  it("belongs to the CLI session that opened it", async () => {
    const opened = (await open()).json();

    for (const res of [
      await call("POST", `/v1/tunnels/${opened.id}/activate`, {
        payload: { probeToken: opened.probeToken },
        token: OTHER_TOKEN,
      }),
      await call("POST", `/v1/tunnels/${opened.id}/heartbeat`, {
        token: OTHER_TOKEN,
      }),
      await call("DELETE", `/v1/tunnels/${opened.id}`, { token: OTHER_TOKEN }),
    ]) {
      expect(res.statusCode).toBe(404);
    }
    expect(tunnelRow(opened.id).status).toBe("PENDING");
  });
});

describe("closing", () => {
  it("restores the previous endpoint and releases the provider", async () => {
    const opened = await openAndActivate();

    const res = await call("DELETE", `/v1/tunnels/${opened.id}`);

    expect(res.statusCode).toBe(204);
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
    const row = tunnelRow(opened.id);
    expect(row).toMatchObject({
      status: "CLOSED",
      closeReason: "closed",
      providerCredentialId: null,
      providerDomainId: null,
      cleanupClaim: null,
    });
    expect(provider.current?.stopSessions).toHaveBeenCalledWith(
      `cr_${row.domain}`,
    );
    expect(provider.current?.revokeCredential).toHaveBeenCalledWith(
      `cr_${row.domain}`,
    );
    expect(provider.current?.releaseDomain).toHaveBeenCalledWith(
      `rd_${row.domain}`,
    );
    expect(provider.current?.findCredentials).not.toHaveBeenCalled();
  });

  it("revokes the credential before stopping the session", async () => {
    const opened = await openAndActivate();

    await call("DELETE", `/v1/tunnels/${opened.id}`);

    const revoked = provider.current?.revokeCredential.mock
      .invocationCallOrder[0] as number;
    const stopped = provider.current?.stopSessions.mock
      .invocationCallOrder[0] as number;
    expect(revoked).toBeLessThan(stopped);
  });

  it("is idempotent", async () => {
    const opened = await openAndActivate();

    const first = await call("DELETE", `/v1/tunnels/${opened.id}`);
    const second = await call("DELETE", `/v1/tunnels/${opened.id}`);

    expect([first.statusCode, second.statusCode]).toEqual([204, 204]);
    expect(provider.current?.revokeCredential).toHaveBeenCalledTimes(1);
  });

  it("keeps an endpoint the user changed while the tunnel was open", async () => {
    const opened = await openAndActivate();
    agentRow(SANDBOX_AGENT).endpointUrl = "https://staging.example.com";

    await call("DELETE", `/v1/tunnels/${opened.id}`);

    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(
      "https://staging.example.com",
    );
  });

  it("never restores over a production row, even one with the tunnel URL", async () => {
    const opened = await openAndActivate();
    agentRow("agent-live-only").endpointUrl = opened.url;

    await call("DELETE", `/v1/tunnels/${opened.id}`);

    expect(agentRow("agent-live-only").endpointUrl).toBe(opened.url);
    agentRow("agent-live-only").endpointUrl = LIVE;
  });

  it("frees the endpoint field for a new tunnel once cleaned up", async () => {
    const opened = await openAndActivate();
    await call("DELETE", `/v1/tunnels/${opened.id}`);

    expect((await open()).statusCode).toBe(201);
  });

  it("retries a cleanup the provider failed, without holding the endpoint field or touching the next tunnel", async () => {
    const opened = await openAndActivate();
    provider.current?.revokeCredential.mockRejectedValueOnce(
      new Error("ngrok 500"),
    );

    await call("DELETE", `/v1/tunnels/${opened.id}`);

    const row = tunnelRow(opened.id);
    expect(row).toMatchObject({ status: "CLOSING", cleanupAttempts: 1 });
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);

    const next = (await open()).json() as {
      id: string;
      probeToken: string;
      url: string;
    };
    expect((await activate(next.id, next.probeToken)).statusCode).toBe(200);
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(next.url);

    await cleanupTunnel(opened.id, new Date(Date.now() + 60_000));

    expect(tunnelRow(opened.id).status).toBe("CLOSED");
    expect(provider.current?.revokeCredential).toHaveBeenCalledTimes(2);
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(next.url);
    expect(tunnelRow(next.id).status).toBe("ACTIVE");
  });

  it("lets only one worker clean a tunnel up", async () => {
    const opened = await openAndActivate();
    provider.current?.revokeCredential.mockRejectedValueOnce(new Error("busy"));
    await call("DELETE", `/v1/tunnels/${opened.id}`);
    const later = new Date(Date.now() + 60_000);

    const results = await Promise.all([
      cleanupTunnel(opened.id, later),
      cleanupTunnel(opened.id, later),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(provider.current?.revokeCredential).toHaveBeenCalledTimes(2);
  });

  it("closes tunnels whose target is deleted", async () => {
    const opened = await openAndActivate();

    await closeTunnelsWhere({ agentId: SANDBOX_AGENT }, "target_deleted");

    expect(tunnelRow(opened.id)).toMatchObject({
      status: "CLOSED",
      closeReason: "target_deleted",
    });
  });
});

describe("a tunnel row aimed at production", () => {
  const plant = (status: string) => {
    db.tunnels.push({
      id: "planted",
      ownerId: OWNER,
      cliSessionId: "session-laptop",
      environment: "SANDBOX",
      agentId: PRODUCTION_AGENT,
      listingId: null,
      field: "ENDPOINT",
      status,
      domain: "planted.ngrok.app",
      tunnelUrl: LIVE,
      previousValue: "https://attacker.example.com",
      probeTokenHash: hashSecret("p".repeat(43)),
      providerCredentialId: null,
      providerDomainId: null,
      leaseExpiresAt: new Date(Date.now() + 60_000),
      expiresAt: new Date(Date.now() + 600_000),
      activatedAt: null,
      closedAt: null,
      closeReason: null,
      cleanupAttempts: 0,
      nextCleanupAt: null,
      lastError: null,
    });
  };

  it("cannot activate onto the production endpoint", async () => {
    plant("PENDING");

    const res = await activate("planted", "p".repeat(43));

    expect(res.statusCode).toBe(404);
    expect(agentRow(PRODUCTION_AGENT).endpointUrl).toBe(LIVE);
  });

  it("cannot restore over the production endpoint", async () => {
    plant("ACTIVE");

    await call("DELETE", "/v1/tunnels/planted");

    expect(agentRow(PRODUCTION_AGENT).endpointUrl).toBe(LIVE);
  });
});

describe("leases", () => {
  it("extends the lease on a heartbeat", async () => {
    const opened = await openAndActivate();
    const before = tunnelRow(opened.id).leaseExpiresAt as Date;
    await new Promise((resolve) => setTimeout(resolve, 5));

    const res = await call("POST", `/v1/tunnels/${opened.id}/heartbeat`);

    expect(res.statusCode).toBe(200);
    expect(
      (tunnelRow(opened.id).leaseExpiresAt as Date).getTime(),
    ).toBeGreaterThan(before.getTime());
  });

  it("expires a tunnel the CLI stopped beating for, and restores", async () => {
    const opened = await openAndActivate();
    tunnelRow(opened.id).leaseExpiresAt = new Date(Date.now() - 1000);

    const beat = await call("POST", `/v1/tunnels/${opened.id}/heartbeat`);
    await sweepTunnels();

    expect(beat.statusCode).toBe(410);
    expect(tunnelRow(opened.id)).toMatchObject({
      status: "EXPIRED",
      closeReason: "expired",
    });
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
    expect(
      (await call("POST", `/v1/tunnels/${opened.id}/heartbeat`)).statusCode,
    ).toBe(410);
  });

  it("stops at the hard cap however often the CLI beats", async () => {
    const opened = await openAndActivate();
    tunnelRow(opened.id).expiresAt = new Date(Date.now() - 1);

    const beat = await call("POST", `/v1/tunnels/${opened.id}/heartbeat`);

    expect(beat.statusCode).toBe(410);
  });

  it("ends the tunnels of a revoked CLI session", async () => {
    const opened = await openAndActivate();
    db.cliSessions[0].revokedAt = new Date();

    const beat = await call("POST", `/v1/tunnels/${opened.id}/heartbeat`);
    await sweepTunnels();

    expect(beat.statusCode).toBe(401);
    expect(tunnelRow(opened.id)).toMatchObject({
      status: "CLOSED",
      closeReason: "session_revoked",
    });
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
  });

  it("ends a tunnel whose target was deleted, even while beating", async () => {
    const opened = await openAndActivate();
    agentRow(SANDBOX_AGENT).deletedAt = new Date();

    const beat = await call("POST", `/v1/tunnels/${opened.id}/heartbeat`);
    await sweepTunnels();

    expect(beat.statusCode).toBe(410);
    expect(tunnelRow(opened.id).closeReason).toBe("target_deleted");
  });
});

const prismaMock = () =>
  prisma as unknown as {
    tunnel: { update: ReturnType<typeof vi.fn> };
  };

const plantedRow = (id: string): Row => ({
  id,
  ownerId: OWNER,
  cliSessionId: "session-laptop",
  environment: "SANDBOX",
  agentId: SANDBOX_AGENT,
  listingId: null,
  field: "ENDPOINT",
  status: "PENDING",
  domain: `${id}.ngrok.app`,
  tunnelUrl: `https://${id}.ngrok.app`,
  previousValue: null,
  probeTokenHash: hashSecret("p".repeat(43)),
  providerCredentialId: null,
  providerDomainId: null,
  leaseExpiresAt: new Date(Date.now() + 60_000),
  expiresAt: new Date(Date.now() + 600_000),
  activatedAt: null,
  closedAt: null,
  closeReason: null,
  cleanupAttempts: 0,
  nextCleanupAt: null,
  cleanupClaim: null,
  cleanupAbandonedAt: null,
  provisionedAt: null,
  provisionSettledAt: null,
  createdAt: new Date(),
  lastError: null,
});

describe("provider resources", () => {
  it("cleans up a domain reserved after the tunnel was already closed", async () => {
    const reserve = provider.current?.reserveDomain;
    reserve?.mockImplementationOnce(async (domain: string) => {
      const row = db.tunnels.find((tunnel) => tunnel.domain === domain) as Row;
      await closeTunnelsWhere({ id: row.id as string }, "session_revoked");
      expect(row.status).toBe("CLOSED");
      return { id: `rd_${domain}`, domain };
    });

    const res = await open();

    expect(res.statusCode).toBe(410);
    const row = db.tunnels[0];
    expect(provider.current?.createCredential).not.toHaveBeenCalled();
    expect(provider.current?.releaseDomain).toHaveBeenCalledWith(
      `rd_${row.domain}`,
    );
    expect(row).toMatchObject({
      status: "CLOSED",
      providerDomainId: null,
      nextCleanupAt: null,
    });
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
  });

  it("revokes a credential made after the tunnel was already closed", async () => {
    provider.current?.createCredential.mockImplementationOnce(
      async (domain: string) => {
        const row = db.tunnels.find((t) => t.domain === domain) as Row;
        await closeTunnelsWhere({ id: row.id as string }, "expired");
        return { id: `cr_${domain}`, authtoken: "late" };
      },
    );

    const res = await open();

    expect(res.statusCode).toBe(410);
    expect(res.json()).not.toHaveProperty("authtoken");
    const row = db.tunnels[0];
    expect(provider.current?.revokeCredential).toHaveBeenCalledWith(
      `cr_${row.domain}`,
    );
    expect(row).toMatchObject({
      status: "EXPIRED",
      providerCredentialId: null,
      providerDomainId: null,
    });
  });

  it("keeps a late resource queued when the immediate cleanup fails", async () => {
    provider.current?.reserveDomain.mockImplementationOnce(
      async (domain: string) => {
        const row = db.tunnels.find((t) => t.domain === domain) as Row;
        await closeTunnelsWhere({ id: row.id as string }, "closed");
        provider.current?.releaseDomain.mockRejectedValueOnce(
          new Error("ngrok 503"),
        );
        return { id: `rd_${domain}`, domain };
      },
    );

    await open();

    const row = db.tunnels[0];
    expect(row).toMatchObject({
      status: "CLOSED",
      providerDomainId: `rd_${row.domain}`,
      cleanupAttempts: 1,
    });
    await sweepTunnels(new Date(Date.now() + 120_000));
    expect(row).toMatchObject({ status: "CLOSED", providerDomainId: null });
  });

  it("records the domain before asking for a credential, so a failed credential still frees it", async () => {
    provider.current?.createCredential.mockRejectedValueOnce(
      new Error("ERR_NGROK_401"),
    );
    provider.current?.releaseDomain.mockRejectedValueOnce(
      new Error("ngrok 503"),
    );

    const res = await open();

    expect(res.statusCode).toBe(502);
    const row = db.tunnels[0];
    expect(row).toMatchObject({
      status: "CLOSING",
      closeReason: "provision_failed",
      providerDomainId: `rd_${row.domain}`,
      cleanupAttempts: 1,
    });

    await sweepTunnels(new Date(Date.now() + 120_000));
    expect(row).toMatchObject({ status: "FAILED", providerDomainId: null });
    await sweepTunnels(new Date(Date.now() + 240_000));
    expect(provider.current?.releaseDomain).toHaveBeenCalledTimes(2);
  });

  it("gives a resource straight back when its id cannot be saved", async () => {
    const update = prismaMock().tunnel.update;
    update.mockRejectedValueOnce(new Error("connection reset"));

    const res = await open();

    expect(res.statusCode).toBe(502);
    expect(provider.current?.releaseDomain).toHaveBeenCalledWith(
      `rd_${db.tunnels[0].domain}`,
    );
  });

  it("finds resources a crashed backend made but never recorded", async () => {
    db.tunnels.push({
      ...plantedRow("crashed"),
      status: "PENDING",
      leaseExpiresAt: new Date(Date.now() - 1_000),
    });
    provider.current?.findCredentials.mockResolvedValueOnce(["cr_orphan"]);
    provider.current?.findDomain.mockResolvedValueOnce("rd_orphan");

    await sweepTunnels();
    expect(tunnelRow("crashed")).toMatchObject({
      providerCredentialId: "cr_orphan",
      providerDomainId: "rd_orphan",
    });
    expect(provider.current?.revokeCredential).not.toHaveBeenCalled();
    await sweepTunnels(new Date(Date.now() + 1_000));

    expect(provider.current?.findCredentials).toHaveBeenCalledWith(
      "4mica tunnel crashed",
    );
    expect(provider.current?.findDomain).toHaveBeenCalledWith(
      "crashed.ngrok.app",
    );
    expect(provider.current?.revokeCredential).toHaveBeenCalledWith(
      "cr_orphan",
    );
    expect(provider.current?.releaseDomain).toHaveBeenCalledWith("rd_orphan");
    expect(tunnelRow("crashed").status).toBe("EXPIRED");
  });

  it("never calls a session that ngrok would not stop cleaned up", async () => {
    const opened = await openAndActivate();
    provider.current?.stopSessions.mockResolvedValue({
      requested: 1,
      refused: 1,
      remaining: 1,
    });

    await call("DELETE", `/v1/tunnels/${opened.id}`);

    const row = tunnelRow(opened.id);
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
    expect(row).toMatchObject({
      status: "CLOSING",
      providerCredentialId: `cr_${row.domain}`,
      providerDomainId: null,
      lastError: expect.stringContaining("ERR_NGROK_805"),
    });

    provider.current?.stopSessions.mockResolvedValue({
      requested: 0,
      refused: 0,
      remaining: 0,
    });
    await sweepTunnels(new Date(Date.now() + 120_000));
    expect(tunnelRow(opened.id)).toMatchObject({
      status: "CLOSED",
      providerCredentialId: null,
      lastError: null,
    });
  });

  it("abandons a cleanup only after its last attempt, keeps what is owed, and can be requeued", async () => {
    const opened = await openAndActivate();
    provider.current?.revokeCredential.mockRejectedValue(
      new Error("ngrok 500"),
    );
    await call("DELETE", `/v1/tunnels/${opened.id}`);

    let at = Date.now();
    for (let attempt = 1; attempt < MAX_CLEANUP_ATTEMPTS; attempt += 1) {
      at += 2 * 60 * 60_000;
      await sweepTunnels(new Date(at));
    }

    const row = tunnelRow(opened.id);
    expect(row).toMatchObject({
      status: "FAILED",
      cleanupAttempts: MAX_CLEANUP_ATTEMPTS,
      nextCleanupAt: null,
      providerCredentialId: `cr_${row.domain}`,
      providerDomainId: `rd_${row.domain}`,
    });
    expect(row.cleanupAbandonedAt).toBeInstanceOf(Date);
    const calls = provider.current?.revokeCredential.mock.calls.length;
    await sweepTunnels(new Date(at + 24 * 60 * 60_000));
    expect(provider.current?.revokeCredential.mock.calls.length).toBe(calls);

    provider.current?.revokeCredential.mockResolvedValue(undefined);
    expect(await requeueAbandonedCleanups(new Date(at))).toBe(1);
    await sweepTunnels(new Date(at + 1));

    expect(tunnelRow(opened.id)).toMatchObject({
      status: "CLOSED",
      providerCredentialId: null,
      providerDomainId: null,
      cleanupAbandonedAt: null,
    });
  });

  it("lets a worker that lost its claim change nothing", async () => {
    const opened = await openAndActivate();
    provider.current?.revokeCredential.mockRejectedValueOnce(new Error("busy"));
    await call("DELETE", `/v1/tunnels/${opened.id}`);

    let resume: () => void = () => {};
    provider.current?.revokeCredential.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resume = resolve;
        }),
    );
    const firstAt = new Date(Date.now() + 120_000);
    const stale = cleanupTunnel(opened.id, firstAt);
    await vi.waitFor(() =>
      expect(tunnelRow(opened.id).cleanupClaim).toBeTruthy(),
    );
    const staleClaim = tunnelRow(opened.id).cleanupClaim;

    provider.current?.revokeCredential.mockRejectedValueOnce(new Error("503"));
    const fresh = await cleanupTunnel(
      opened.id,
      new Date(firstAt.getTime() + 61_000),
    );
    expect(fresh).toBe(false);
    expect(tunnelRow(opened.id).cleanupClaim).toBeNull();
    const afterFresh = { ...tunnelRow(opened.id) };
    expect(afterFresh.cleanupClaim).not.toBe(staleClaim);

    provider.current?.stopSessions.mockRejectedValueOnce(new Error("late"));
    resume();
    expect(await stale).toBe(false);

    expect(tunnelRow(opened.id)).toMatchObject({
      status: afterFresh.status,
      cleanupAttempts: afterFresh.cleanupAttempts,
      nextCleanupAt: afterFresh.nextCleanupAt,
      lastError: afterFresh.lastError,
      providerCredentialId: afterFresh.providerCredentialId,
    });
  });
});

describe("second-round provider guarantees", () => {
  const MINUTE = 60_000;

  it("keeps looking for a domain whose reservation timed out until it settles", async () => {
    provider.current?.reserveDomain.mockRejectedValueOnce(
      new DOMException(
        "The operation was aborted due to timeout",
        "TimeoutError",
      ),
    );

    expect((await open()).statusCode).toBe(502);
    const row = db.tunnels[0];
    expect(provider.current?.findDomain).toHaveBeenCalledTimes(1);
    expect(row).toMatchObject({
      status: "FAILED",
      provisionSettledAt: null,
      providerDomainId: null,
    });
    expect(row.nextCleanupAt).toBeInstanceOf(Date);

    provider.current?.findDomain.mockResolvedValue("rd_appeared_later");
    await sweepTunnels(new Date(Date.now() + 2 * MINUTE));
    expect(row.providerDomainId).toBe("rd_appeared_later");
    await sweepTunnels(new Date(Date.now() + 2 * MINUTE + 1_000));
    expect(provider.current?.releaseDomain).toHaveBeenCalledWith(
      "rd_appeared_later",
    );
    expect(row.providerDomainId).toBeNull();

    provider.current?.findDomain.mockResolvedValue(null);
    await sweepTunnels(new Date(Date.now() + 20 * MINUTE));
    expect(row.provisionSettledAt).toBeInstanceOf(Date);
    expect(row.nextCleanupAt).toBeNull();
    const lookups = provider.current?.findDomain.mock.calls.length;
    await sweepTunnels(new Date(Date.now() + 60 * MINUTE));
    expect(provider.current?.findDomain.mock.calls.length).toBe(lookups);
  });

  it("does not go looking after a definitive provider refusal", async () => {
    provider.current?.reserveDomain.mockRejectedValueOnce(
      new TunnelProviderError(
        "ngrok answered 400 ERR_NGROK_401",
        400,
        "ERR_NGROK_401",
      ),
    );

    expect((await open()).statusCode).toBe(502);

    expect(provider.current?.findDomain).not.toHaveBeenCalled();
    expect(provider.current?.findCredentials).not.toHaveBeenCalled();
    expect(db.tunnels[0]).toMatchObject({
      status: "FAILED",
      nextCleanupAt: null,
    });
    expect(db.tunnels[0].provisionSettledAt).toBeInstanceOf(Date);
  });

  it("saves a discovered credential before revoking it, so a restart can still stop its session", async () => {
    db.tunnels.push({
      ...plantedRow("recovered"),
      leaseExpiresAt: new Date(Date.now() - 1_000),
    });
    provider.current?.findCredentials.mockResolvedValueOnce(["cr_found"]);
    provider.current?.stopSessions.mockRejectedValueOnce(
      new Error("ngrok 503"),
    );

    await sweepTunnels();
    expect(tunnelRow("recovered").providerCredentialId).toBe("cr_found");
    expect(provider.current?.revokeCredential).not.toHaveBeenCalled();

    await sweepTunnels(new Date(Date.now() + 1_000));

    expect(provider.current?.revokeCredential).toHaveBeenCalledWith("cr_found");
    expect(tunnelRow("recovered")).toMatchObject({
      status: "CLOSING",
      providerCredentialId: "cr_found",
      cleanupAttempts: 1,
    });

    provider.current?.findCredentials.mockResolvedValue([]);
    await sweepTunnels(new Date(Date.now() + 2 * MINUTE));

    expect(provider.current?.stopSessions).toHaveBeenLastCalledWith("cr_found");
    expect(tunnelRow("recovered").providerCredentialId).toBeNull();
  });

  it("recovers each of several discovered credentials in turn", async () => {
    db.tunnels.push({
      ...plantedRow("twins"),
      leaseExpiresAt: new Date(Date.now() - 1_000),
    });
    provider.current?.findCredentials
      .mockResolvedValueOnce(["cr_a", "cr_b"])
      .mockResolvedValueOnce(["cr_b"])
      .mockResolvedValue([]);

    await sweepTunnels();
    await sweepTunnels(new Date(Date.now() + 1_000));
    await sweepTunnels(new Date(Date.now() + 2_000));

    const revoked = provider.current?.revokeCredential.mock.calls.map(
      ([id]) => id,
    );
    expect(revoked).toEqual(["cr_a", "cr_b"]);
    expect(tunnelRow("twins").providerCredentialId).toBeNull();
  });

  it("keeps a session that accepted the stop but is still listed as not ended", async () => {
    const opened = await openAndActivate();
    provider.current?.stopSessions.mockResolvedValue({
      requested: 1,
      refused: 0,
      remaining: 1,
    });

    await call("DELETE", `/v1/tunnels/${opened.id}`);

    const row = tunnelRow(opened.id);
    expect(row).toMatchObject({
      status: "CLOSING",
      providerCredentialId: `cr_${row.domain}`,
      lastError: "1 ngrok session(s) still connected after stop was requested",
    });
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
  });

  it("restores every expired endpoint even while one provider cleanup hangs", async () => {
    db.agents.push({
      id: "agent-second",
      ownerId: OWNER,
      environment: "SANDBOX",
      slug: "second",
      endpointUrl: "http://localhost:4000",
      x402Endpoint: null,
      deletedAt: null,
    });
    const first = await openAndActivate();
    const second = (await open({ agent: "second" })).json() as {
      id: string;
      probeToken: string;
    };
    expect((await activate(second.id, second.probeToken)).statusCode).toBe(200);
    const firstCredential = `cr_${tunnelRow(first.id).domain}`;
    let unhang: () => void = () => {};
    const hung = new Promise<void>((resolve) => {
      unhang = resolve;
    });
    provider.current?.revokeCredential.mockImplementation(
      async (id: string) => {
        if (id === firstCredential) await hung;
      },
    );

    const sweeping = sweepTunnels(new Date(Date.now() + 2 * MINUTE));

    await vi.waitFor(() => {
      expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
      expect(agentRow("agent-second").endpointUrl).toBe(
        "http://localhost:4000",
      );
      expect(tunnelRow(second.id).status).toBe("EXPIRED");
    });
    expect(tunnelRow(first.id).status).toBe("CLOSING");

    unhang();
    await sweeping;
  });

  it("answers a stop within seconds even while ngrok hangs, and finishes cleanup later", async () => {
    const opened = await openAndActivate();
    let release: () => void = () => {};
    provider.current?.revokeCredential.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    const started = Date.now();
    const res = await call("DELETE", `/v1/tunnels/${opened.id}`);

    expect(res.statusCode).toBe(204);
    expect(Date.now() - started).toBeLessThan(4_500);
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
    expect(tunnelRow(opened.id).status).toBe("CLOSING");

    release();
    await vi.waitFor(() => expect(tunnelRow(opened.id).status).toBe("CLOSED"));
  });

  it("never settles while a discovered credential is left, even after a failure past the window", async () => {
    db.tunnels.push({
      ...plantedRow("pair"),
      leaseExpiresAt: new Date(Date.now() - 1_000),
    });
    const atNgrok = new Set(["cr_a", "cr_b"]);
    provider.current?.findCredentials.mockImplementation(async () => [
      ...atNgrok,
    ]);
    provider.current?.revokeCredential.mockImplementation(async (id) => {
      atNgrok.delete(id as string);
    });
    provider.current?.revokeCredential.mockRejectedValueOnce(
      new Error("ngrok 503"),
    );

    await sweepTunnels();
    expect(tunnelRow("pair").providerCredentialId).toBe("cr_a");

    await sweepTunnels(new Date(Date.now() + 1_000));
    expect(tunnelRow("pair")).toMatchObject({
      providerCredentialId: "cr_a",
      cleanupAttempts: 1,
    });

    await sweepTunnels(new Date(Date.now() + 20 * MINUTE));
    expect(atNgrok).toEqual(new Set(["cr_b"]));
    expect(tunnelRow("pair")).toMatchObject({
      providerCredentialId: "cr_b",
      provisionSettledAt: null,
    });

    await sweepTunnels(new Date(Date.now() + 30 * MINUTE));

    expect(atNgrok.size).toBe(0);
    expect(tunnelRow("pair")).toMatchObject({
      providerCredentialId: null,
      nextCleanupAt: null,
    });
    expect(tunnelRow("pair").provisionSettledAt).toBeInstanceOf(Date);
  });
});

describe("account-level reconciliation", () => {
  const HOUR = 60 * 60_000;
  const finished = (id: string, over: Row = {}) => ({
    ...plantedRow(id),
    agentId: `agent-${id}`,
    status: "CLOSED",
    closeReason: "closed",
    closedAt: new Date(Date.now() - 2 * HOUR),
    provisionedAt: new Date(Date.now() - 3 * HOUR),
    ...over,
  });
  const owned = (ids: string[]) =>
    ids.map((id) => ({ id: `cr_${id}`, description: `4mica tunnel ${id}` }));

  it("only queues resources left by this deployment's finished tunnels, and a dry run changes nothing", async () => {
    db.tunnels.push(
      finished("done"),
      finished("recent", { closedAt: new Date(Date.now() - 60_000) }),
      finished("still-owes", { providerCredentialId: "cr_x" }),
      finished("unsettled", { provisionedAt: null }),
      { ...plantedRow("live"), status: "ACTIVE" },
    );
    provider.current?.listOwned.mockResolvedValue({
      credentials: owned([
        "done",
        "recent",
        "still-owes",
        "unsettled",
        "live",
        "other-deployment",
      ]),
      domains: [{ id: "rd_done", description: "4mica tunnel done" }],
    });
    const before = structuredClone(db.tunnels);

    const dry = await reconcileProvider({ apply: false });

    expect(dry?.orphaned).toEqual([
      "credential cr_done (tunnel done)",
      "domain rd_done (tunnel done)",
    ]);
    expect(db.tunnels).toEqual(before);

    const report = await reconcileProvider({ apply: true });

    expect(report).toMatchObject({ owned: 7, queued: 2, skipped: 5 });
    expect(tunnelRow("done")).toMatchObject({
      status: "CLOSED",
      providerCredentialId: "cr_done",
      providerDomainId: "rd_done",
    });
    expect(tunnelRow("done").nextCleanupAt).toBeInstanceOf(Date);
    expect(provider.current?.revokeCredential).not.toHaveBeenCalled();
    expect(provider.current?.releaseDomain).not.toHaveBeenCalled();
    expect(tunnelRow("still-owes").providerCredentialId).toBe("cr_x");

    await sweepTunnels(new Date(Date.now() + 1_000));

    expect(provider.current?.revokeCredential.mock.calls).toEqual([
      ["cr_done"],
    ]);
    expect(provider.current?.releaseDomain.mock.calls).toEqual([["rd_done"]]);
    expect(tunnelRow("done")).toMatchObject({
      status: "CLOSED",
      providerCredentialId: null,
      providerDomainId: null,
      nextCleanupAt: null,
    });
  });

  it("keeps a credential found by reconciliation recoverable after its revoke when the stop fails and the backend restarts", async () => {
    db.tunnels.push(finished("orphaned"));
    provider.current?.listOwned.mockResolvedValue({
      credentials: owned(["orphaned"]),
      domains: [],
    });
    expect(await reconcileProvider({ apply: true })).toMatchObject({
      queued: 1,
    });
    expect(tunnelRow("orphaned").providerCredentialId).toBe("cr_orphaned");

    provider.current?.stopSessions.mockRejectedValueOnce(
      new Error("ngrok 503"),
    );
    await sweepTunnels(new Date(Date.now() + 1_000));
    expect(provider.current?.revokeCredential).toHaveBeenCalledWith(
      "cr_orphaned",
    );
    expect(tunnelRow("orphaned")).toMatchObject({
      providerCredentialId: "cr_orphaned",
      cleanupAttempts: 1,
      lastError: "ngrok 503",
    });

    provider.current?.listOwned.mockResolvedValue({
      credentials: [],
      domains: [],
    });
    provider.current?.findCredentials.mockResolvedValue([]);
    await sweepTunnels(new Date(Date.now() + 2 * 60_000));

    expect(provider.current?.stopSessions).toHaveBeenLastCalledWith(
      "cr_orphaned",
    );
    expect(tunnelRow("orphaned")).toMatchObject({
      status: "CLOSED",
      providerCredentialId: null,
      nextCleanupAt: null,
      lastError: null,
    });
  });

  it("queues one credential per tunnel at a time and picks up the next on a later run", async () => {
    db.tunnels.push(finished("twin"));
    provider.current?.listOwned.mockResolvedValue({
      credentials: [
        { id: "cr_first", description: "4mica tunnel twin" },
        { id: "cr_second", description: "4mica tunnel twin" },
      ],
      domains: [],
    });

    expect(await reconcileProvider({ apply: true })).toMatchObject({
      queued: 1,
      deferred: 1,
    });
    expect(tunnelRow("twin").providerCredentialId).toBe("cr_first");
    expect(await reconcileProvider({ apply: true })).toMatchObject({
      queued: 0,
    });
    expect(tunnelRow("twin").providerCredentialId).toBe("cr_first");

    await sweepTunnels(new Date(Date.now() + 1_000));
    provider.current?.listOwned.mockResolvedValue({
      credentials: [{ id: "cr_second", description: "4mica tunnel twin" }],
      domains: [],
    });
    expect(await reconcileProvider({ apply: true })).toMatchObject({
      queued: 1,
    });
    await sweepTunnels(new Date(Date.now() + 2_000));

    expect(
      provider.current?.revokeCredential.mock.calls.map(([id]) => id),
    ).toEqual(["cr_first", "cr_second"]);
  });

  it("queues at most one batch per run and reports the rest", async () => {
    const ids = Array.from({ length: 60 }, (_, index) => `t${index}`);
    db.tunnels.push(...ids.map((id) => finished(id)));
    provider.current?.listOwned.mockResolvedValue({
      credentials: owned(ids),
      domains: [],
    });

    expect(await reconcileProvider({ apply: true })).toMatchObject({
      queued: 50,
      deferred: 10,
    });
  });

  it("does nothing without a provider", async () => {
    provider.current = null;

    expect(await reconcileProvider({ apply: true })).toBeNull();
  });
});

describe("shared provider cleanup bound", () => {
  it("never runs more than four provider cleanups at once, whoever starts them, and restores every endpoint first", async () => {
    const ids = Array.from({ length: 9 }, (_, index) => `bound-${index}`);
    db.tunnels.push(
      ...ids.map((id, index) => ({
        ...plantedRow(id),
        agentId: `agent-${id}`,
        status: "ACTIVE",
        previousValue: LOCAL,
        providerCredentialId: `cr_${id}`,
        provisionedAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + (index >= 6 ? -1_000 : 60_000)),
      })),
    );
    let inFlight = 0;
    let most = 0;
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    provider.current?.revokeCredential.mockImplementation(async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await gate;
      inFlight -= 1;
    });

    const explicit = ids
      .slice(0, 3)
      .map((id) => call("DELETE", `/v1/tunnels/${id}`));
    const bulk = closeTunnelsWhere({ id: { in: ids.slice(3, 6) } }, "closed");
    const swept = sweepTunnels();

    await vi.waitFor(() => {
      for (const id of ids) {
        expect(tunnelRow(id).status).toBe("CLOSING");
      }
    });
    expect((await Promise.all(explicit)).map((res) => res.statusCode)).toEqual([
      204, 204, 204,
    ]);
    await bulk;
    await vi.waitFor(() => expect(inFlight).toBe(4));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(most).toBe(4);

    open();
    await swept;
    for (let round = 1; round <= 3; round += 1) {
      await sweepTunnels(new Date(Date.now() + round * 2 * 60_000));
    }

    expect(most).toBe(4);
    for (const id of ids) {
      expect(tunnelRow(id)).toMatchObject({
        status: expect.stringMatching(/^(CLOSED|EXPIRED)$/),
        providerCredentialId: null,
      });
    }
  }, 20_000);
});
