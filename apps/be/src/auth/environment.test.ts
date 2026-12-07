import type { FastifyPluginCallback } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initApp } from "@/server";
import { authenticateApiKey } from "./api-key";
import { parseEnvironment } from "./environment";

const { apiKey } = vi.hoisted(() => ({
  apiKey: { findUnique: vi.fn(), update: vi.fn() },
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(() => ({
    authenticateRequest: vi.fn(),
    users: { getUser: vi.fn() },
  })),
}));

vi.mock("@4mica/db", () => ({
  prisma: { apiKey },
  disconnect: vi.fn(async () => {}),
}));

const probe: FastifyPluginCallback = (app, _opts, done) => {
  app.get("/probe", async (request) => ({
    environment: request.environment,
  }));
  app.get(
    "/v1/probe",
    { onRequest: [authenticateApiKey] },
    async (request) => ({ environment: request.environment }),
  );
  done();
};

const storedKey = (environment: "SANDBOX" | "PRODUCTION") => ({
  id: "key_1",
  ownerId: "owner_1",
  environment,
  listingId: null,
  agentId: null,
  revokedAt: null,
  expiresAt: null,
  owner: { banned: false, locked: false, deletedAt: null },
  listing: null,
  agent: null,
});

describe("parseEnvironment", () => {
  it("defaults to production when the client says nothing", () => {
    expect(parseEnvironment(undefined)).toBe("PRODUCTION");
    expect(parseEnvironment("  ")).toBe("PRODUCTION");
  });

  it("reads either environment case-insensitively", () => {
    expect(parseEnvironment("Sandbox")).toBe("SANDBOX");
    expect(parseEnvironment("production")).toBe("PRODUCTION");
  });

  it("refuses anything else", () => {
    expect(parseEnvironment("staging")).toBeNull();
    expect(parseEnvironment(["sandbox", "production"])).toBeNull();
  });

  it.each([
    "constructor",
    "__proto__",
    "toString",
    "hasOwnProperty",
    "valueOf",
    "prototype",
  ])("refuses the inherited property name %s", (name) => {
    expect(parseEnvironment(name)).toBeNull();
  });
});

describe("request environment", () => {
  let app: Awaited<ReturnType<typeof initApp>>;

  beforeEach(async () => {
    apiKey.findUnique.mockReset();
    apiKey.update.mockReset().mockResolvedValue({});
    app = await initApp([{ plugin: probe }]);
  });

  afterEach(async () => {
    await app.close();
  });

  it("keeps clients without the header on production", async () => {
    const res = await app.inject({ method: "GET", url: "/probe" });
    expect(res.json()).toEqual({ environment: "PRODUCTION" });
  });

  it("selects sandbox from the header", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/probe",
      headers: { "x-environment": "sandbox" },
    });
    expect(res.json()).toEqual({ environment: "SANDBOX" });
  });

  it("rejects an unknown environment before any route runs", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/probe",
      headers: { "x-environment": "staging" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("invalid_environment");
  });

  it.each([
    "constructor",
    "__proto__",
    "toString",
  ])("answers 400 to the inherited property name %s", async (name) => {
    const res = await app.inject({
      method: "GET",
      url: "/probe",
      headers: { "x-environment": name },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("invalid_environment");
  });

  it("takes the environment from the API key, not the header", async () => {
    apiKey.findUnique.mockResolvedValue(storedKey("SANDBOX"));
    const res = await app.inject({
      method: "GET",
      url: "/v1/probe",
      headers: { authorization: "Bearer 4mica_sk_test" },
    });
    expect(res.json()).toEqual({ environment: "SANDBOX" });
  });

  it("refuses a header that disagrees with the API key", async () => {
    apiKey.findUnique.mockResolvedValue(storedKey("SANDBOX"));
    const res = await app.inject({
      method: "GET",
      url: "/v1/probe",
      headers: {
        authorization: "Bearer 4mica_sk_test",
        "x-environment": "production",
      },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("environment_mismatch");
  });
});
