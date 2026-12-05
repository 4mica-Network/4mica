import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolvePlatform, withEnvironment } from "../core/platform.js";
import { ngrokConnect, openTunnel } from "../core/tunnel/session.js";
import { GRANTED, type MockPlatform, mockPlatform } from "../test/platform.js";
import { runCommand } from "../test/run.js";
import { pinJson } from "../test/shape.js";
import EnvUse from "./env/use.js";
import Tunnel from "./tunnel.js";

const { ngrokSdk } = vi.hoisted(() => {
  const state = {
    authtoken: "",
    domain: "",
    forwardsTo: "",
    stop: undefined as undefined | (() => void),
    closed: 0,
    listenFails: undefined as undefined | Error,
  };
  class SessionBuilder {
    authtoken(token: string) {
      state.authtoken = token;
      return this;
    }
    handleStopCommand(handler: () => void) {
      state.stop = handler;
      return this;
    }
    async connect() {
      return {
        httpEndpoint: () => ({
          domain(domain: string) {
            state.domain = domain;
            return this;
          },
          async listenAndForward(to: string) {
            if (state.listenFails) throw state.listenFails;
            state.forwardsTo = to;
            return {};
          },
        }),
        close: async () => {
          state.closed += 1;
        },
      };
    }
  }
  return { ngrokSdk: { state, SessionBuilder } };
});

vi.mock("@ngrok/ngrok", () => ({ SessionBuilder: ngrokSdk.SessionBuilder }));

vi.setConfig({ testTimeout: 20_000 });

let home: string;
let platform: MockPlatform;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "4mica-cli-"));
  platform = await mockPlatform();
  platform.tokens.add(GRANTED);
  Object.assign(ngrokSdk.state, {
    authtoken: "",
    domain: "",
    forwardsTo: "",
    stop: undefined,
    closed: 0,
    listenFails: undefined,
  });
});

afterEach(async () => {
  await platform.close();
});

const run = (argv: string[]) =>
  runCommand(Tunnel, argv, home, {
    FOURMICA_API_URL: platform.url,
    FOURMICA_TOKEN: GRANTED,
  });

const sandbox = () =>
  withEnvironment(
    resolvePlatform({ FOURMICA_API_URL: platform.url }),
    "sandbox",
  );

const options = (
  connect = vi.fn(async () => ({ close: vi.fn(async () => {}) })),
) => ({
  platform: sandbox(),
  token: GRANTED,
  target: { kind: "agent" as const, slug: "atlas" },
  field: "ENDPOINT" as const,
  local: { host: "127.0.0.1", port: 3000 },
  connect,
});

describe("4mica tunnel", () => {
  it("refuses production before calling the platform", async () => {
    const byDefault = await run(["--agent", "atlas", "--port", "3000"]);
    await runCommand(EnvUse, ["sandbox"], home);
    const byFlag = await run([
      "--agent",
      "atlas",
      "--port",
      "3000",
      "--env",
      "production",
    ]);

    for (const outcome of [byDefault, byFlag]) {
      expect(outcome.error?.code).toBe("TUNNEL_ENVIRONMENT_NOT_SUPPORTED");
      expect(outcome.error?.message).toBe(
        "Tunneling is only available in the Sandbox environment.",
      );
    }
    expect(platform.tunnelCalls).toEqual([]);
  });

  it("is refused by the platform too, whatever the cli does", async () => {
    await expect(
      openTunnel({
        ...options(),
        platform: withEnvironment(sandbox(), "production"),
      }),
    ).rejects.toMatchObject({ code: "TUNNEL_ENVIRONMENT_NOT_SUPPORTED" });
  });

  it("connects before activating, and closes when the platform ends it", async () => {
    platform.tunnelStatus.heartbeat = 410;

    const outcome = await run([
      "--agent",
      "atlas",
      "--port",
      "3000",
      "--env",
      "sandbox",
    ]);

    expect(platform.tunnelCalls).toEqual([
      "create",
      "activate",
      "heartbeat",
      "close",
    ]);
    expect(ngrokSdk.state).toMatchObject({
      authtoken: "ngrok-token",
      domain: "t1.ngrok.app",
      forwardsTo: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
    });
    expect(ngrokSdk.state.stop).toBeTypeOf("function");
    expect(outcome.stdout).toContain("https://t1.ngrok.app");
    expect(outcome.stderr).toContain("environment: sandbox");
    expect(outcome.error?.code).toBe("TUNNEL_EXPIRED");
    expect(platform.environments.every((env) => env === "sandbox")).toBe(true);
  });

  it("stops on Ctrl-C, restores the endpoint, and reports the tunnel", async () => {
    const running = run([
      "--agent",
      "atlas",
      "--port",
      "3000",
      "--env",
      "sandbox",
      "--json",
    ]);
    await vi.waitFor(() => expect(platform.tunnelCalls).toContain("activate"));
    await vi.waitFor(() =>
      expect(process.listenerCount("SIGINT")).toBeGreaterThan(0),
    );

    process.emit("SIGINT");
    const outcome = await running;

    expect(outcome.error).toBeUndefined();
    expect(platform.tunnelCalls.at(-1)).toBe("close");
    expect(outcome.json).toMatchObject({
      environment: "sandbox",
      tunnel: { id: "tunnel-1", url: "https://t1.ngrok.app" },
      ended: "stopped",
    });
    pinJson("tunnel", outcome.json);
  });

  it("ends when the platform stops the ngrok session", async () => {
    const running = run([
      "--agent",
      "atlas",
      "--port",
      "3000",
      "--env",
      "sandbox",
    ]);
    await vi.waitFor(() => expect(platform.tunnelCalls).toContain("activate"));

    ngrokSdk.state.stop?.();
    const outcome = await running;

    expect(outcome.error?.message).toContain("the platform ended it");
    expect(platform.tunnelCalls.at(-1)).toBe("close");
    expect(ngrokSdk.state.closed).toBeGreaterThan(0);
  });

  it("uses the environment chosen with env use", async () => {
    platform.tunnelStatus.heartbeat = 410;
    await runCommand(EnvUse, ["sandbox"], home);

    await run(["--agent", "atlas", "--port", "3000"]);

    expect(platform.tunnelCalls[0]).toBe("create");
  });

  it("never activates when the tunnel cannot connect", async () => {
    const connect = vi.fn(async () => {
      throw new Error("ERR_NGROK_108");
    });

    await expect(openTunnel(options(connect))).rejects.toThrow("ERR_NGROK_108");
    expect(platform.tunnelCalls).toEqual(["create", "close"]);
  });

  it("closes the tunnel when activation fails", async () => {
    platform.tunnelStatus.activate = 409;
    const close = vi.fn(async () => {});

    await expect(
      openTunnel(options(vi.fn(async () => ({ close })))),
    ).rejects.toMatchObject({ code: "TUNNEL_ACTIVATE" });
    expect(platform.tunnelCalls).toEqual(["create", "activate", "close"]);
    expect(close).toHaveBeenCalled();
  });

  it("stops once, however many times it is asked", async () => {
    const close = vi.fn(async () => {});
    const tunnel = await openTunnel(options(vi.fn(async () => ({ close }))));

    await Promise.all([tunnel.close(), tunnel.close()]);

    expect(await tunnel.ended).toBe("stopped");
    expect(
      platform.tunnelCalls.filter((call) => call === "close"),
    ).toHaveLength(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("closes a half-open ngrok session when the endpoint cannot listen", async () => {
    const original = new Error("ERR_NGROK_8012: domain is not reserved");
    ngrokSdk.state.listenFails = original;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        ngrokConnect({
          addr: "127.0.0.1:1",
          authtoken: "t",
          domain: "d.ngrok.app",
          onStopped: () => {},
        }),
      ).rejects.toBe(original);
    }
    expect(ngrokSdk.state.closed).toBe(3);
  });

  it("stops forwarding locally before it waits on the platform", async () => {
    const order: string[] = [];
    platform.tunnelHangs.add("close");
    const tunnel = await openTunnel({
      ...options(
        vi.fn(async () => ({
          close: vi.fn(async () => {
            order.push("listener");
          }),
        })),
      ),
      closeDeadlineMs: 300,
      onWarning: (message) => order.push(`warn:${message}`),
    });

    const started = Date.now();
    const closing = tunnel.close();
    await vi.waitFor(() => expect(order[0]).toBe("listener"));
    await closing;

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(order[0]).toBe("listener");
    expect(order[1]).toContain("lease runs out");
    expect(await tunnel.ended).toBe("stopped");
  });

  it("releases the local forward before telling the platform when activation fails", async () => {
    const order: string[] = [];
    platform.tunnelStatus.activate = 409;
    platform.tunnelHangs.add("close");

    await expect(
      openTunnel({
        ...options(
          vi.fn(async () => ({
            close: vi.fn(async () => {
              order.push("listener");
            }),
          })),
        ),
        closeDeadlineMs: 300,
      }),
    ).rejects.toMatchObject({ code: "TUNNEL_ACTIVATE" });
    expect(order).toEqual(["listener"]);
  });

  it("asks for exactly one of --agent or --api", async () => {
    const neither = await run(["--port", "3000", "--env", "sandbox"]);
    const both = await run([
      "--agent",
      "a",
      "--api",
      "b",
      "--port",
      "3000",
      "--env",
      "sandbox",
    ]);

    expect(neither.error?.oclif?.exit).toBe(2);
    expect(both.error?.oclif?.exit).toBe(2);
    expect(platform.tunnelCalls).toEqual([]);
  });
});
