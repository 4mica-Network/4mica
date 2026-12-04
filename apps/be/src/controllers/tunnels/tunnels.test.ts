import { clearUserCache } from "@auth/user-store";
import { tunnelRoutes } from "@routes/tunnels";
import { hashSecret } from "@utils/secrets";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initApp } from "@/server";
import { cleanupTunnel, closeTunnelsWhere, sweepTunnels } from "./lifecycle";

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
      provision: ReturnType<typeof vi.fn>;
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
  const LIVE = ["PENDING", "ACTIVE", "CLOSING"];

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
  provision: vi.fn(async (domain: string) => ({
    domain,
    domainId: `rd_${domain}`,
    credentialId: `cr_${domain}`,
    authtoken: "ngrok-authtoken",
  })),
  stopSessions: vi.fn(async () => {}),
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
    expect(provider.current?.provision).toHaveBeenCalledTimes(1);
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
    provider.current?.provision.mockRejectedValueOnce(new Error("ngrok down"));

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
    expect(provider.current?.provision).toHaveBeenCalledTimes(2);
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
    expect(row).toMatchObject({ status: "CLOSED", closeReason: "closed" });
    expect(provider.current?.stopSessions).toHaveBeenCalledWith(
      row.providerCredentialId,
    );
    expect(provider.current?.revokeCredential).toHaveBeenCalledWith(
      row.providerCredentialId,
    );
    expect(provider.current?.releaseDomain).toHaveBeenCalledWith(
      row.providerDomainId,
    );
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

  it("retries a cleanup the provider failed", async () => {
    const opened = await openAndActivate();
    provider.current?.revokeCredential.mockRejectedValueOnce(
      new Error("ngrok 500"),
    );

    await call("DELETE", `/v1/tunnels/${opened.id}`);

    const row = tunnelRow(opened.id);
    expect(row).toMatchObject({ status: "CLOSING", cleanupAttempts: 1 });
    expect(agentRow(SANDBOX_AGENT).endpointUrl).toBe(LOCAL);
    expect((await open()).statusCode).toBe(409);

    await sweepTunnels(new Date(Date.now() + 60_000));

    expect(tunnelRow(opened.id).status).toBe("CLOSED");
    expect(provider.current?.revokeCredential).toHaveBeenCalledTimes(2);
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
