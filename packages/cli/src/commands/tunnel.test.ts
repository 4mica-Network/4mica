import { mkdtemp } from "node:fs/promises";
import { createServer, get } from "node:http";
import type { AddressInfo } from "node:net";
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
    closeHangs: false,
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
            state.forwardsTo = to;
            if (state.listenFails) throw state.listenFails;
            return {};
          },
        }),
        close: async () => {
          state.closed += 1;
          if (state.closeHangs) await new Promise(() => {});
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
    closeHangs: false,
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

  it("keeps one heartbeat in flight and stops locally when a hanging platform lets the lease lapse", async () => {
    platform.tunnelHangs.add("heartbeat");
    platform.tunnelLease.leaseSeconds = 3;
    const close = vi.fn(async () => {});
    const started = Date.now();

    const tunnel = await openTunnel({
      ...options(vi.fn(async () => ({ close }))),
      heartbeatTimeoutMs: 5_000,
    });

    expect(await tunnel.ended).toBe("expired");
    expect(Date.now() - started).toBeLessThan(4_500);
    expect(platform.tunnelMaxInFlight).toBe(1);
    await tunnel.close();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("gives up a heartbeat after its timeout and tries again", async () => {
    platform.tunnelHangs.add("heartbeat");
    platform.tunnelLease.leaseSeconds = 4;

    const tunnel = await openTunnel({
      ...options(),
      heartbeatTimeoutMs: 300,
    });

    expect(await tunnel.ended).toBe("expired");
    expect(
      platform.tunnelCalls.filter((call) => call === "heartbeat").length,
    ).toBeGreaterThan(1);
    expect(platform.tunnelMaxInFlight).toBe(1);
  });

  it("stops locally when the platform keeps failing until the lease runs out", async () => {
    platform.tunnelStatus.heartbeat = 503;
    platform.tunnelLease.leaseSeconds = 2;
    const warnings: string[] = [];
    const close = vi.fn(async () => {});

    const tunnel = await openTunnel({
      ...options(vi.fn(async () => ({ close }))),
      onWarning: (message) => warnings.push(message),
    });

    expect(await tunnel.ended).toBe("expired");
    await tunnel.close();
    expect(close).toHaveBeenCalled();
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("stops at the absolute expiry even while the lease keeps renewing", async () => {
    platform.tunnelLease.expiresAt = new Date(Date.now() + 1_500).toISOString();

    const started = Date.now();
    const tunnel = await openTunnel(options());

    expect(await tunnel.ended).toBe("expired");
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(platform.tunnelCalls).toContain("heartbeat");
  });

  it("keeps running while heartbeats renew the lease", async () => {
    platform.tunnelLease.leaseSeconds = 2;
    const tunnel = await openTunnel(options());
    let ended: string | undefined;
    void tunnel.ended.then((end) => {
      ended = end;
    });

    await new Promise((resolve) => setTimeout(resolve, 4_500));

    expect(ended).toBeUndefined();
    expect(
      platform.tunnelCalls.filter((call) => call === "heartbeat").length,
    ).toBeGreaterThanOrEqual(3);
    await tunnel.close();
    expect(await tunnel.ended).toBe("stopped");
  });

  it.each([
    [403, "session_revoked"],
    [404, "expired"],
  ])("ends on a definitive %i heartbeat answer", async (status, end) => {
    platform.tunnelStatus.heartbeat = status;

    const tunnel = await openTunnel(options());

    expect(await tunnel.ended).toBe(end);
  });

  it("stops forwarding even when the ngrok session never finishes closing", async () => {
    let addr = "";
    const connect = vi.fn(async (args: { addr: string }) => {
      addr = args.addr;
      return { close: () => new Promise<void>(() => {}) };
    });
    const tunnel = await openTunnel({
      ...options(connect as never),
      listenerCloseMs: 200,
    });
    const reachable = await fetch(`http://${addr}/`, {
      headers: { connection: "close" },
    }).then((answer) => answer.text());
    expect(typeof reachable).toBe("string");

    const started = Date.now();
    await Promise.all([tunnel.close(), tunnel.close()]);

    expect(Date.now() - started).toBeLessThan(2_000);
    await expect(fetch(`http://${addr}/`)).rejects.toThrow();
    expect(await tunnel.ended).toBe("stopped");
  });

  it("cuts an open stream through the tunnel when it stops", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: first\n\n");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as AddressInfo).port;
    let addr = "";
    const tunnel = await openTunnel({
      ...options(
        vi.fn(async (args: { addr: string }) => {
          addr = args.addr;
          return { close: vi.fn(async () => {}) };
        }) as never,
      ),
      local: { host: "127.0.0.1", port },
    });

    const [host, proxyPort] = addr.split(":");
    const cut = new Promise<{ first: string; complete: boolean }>(
      (resolve, reject) => {
        get({ host, port: Number(proxyPort), path: "/stream" }, (answer) => {
          let first = "";
          answer.once("data", (chunk: Buffer) => {
            first = chunk.toString();
            void tunnel.close();
          });
          answer.on("error", () => {});
          answer.on("close", () =>
            resolve({ first, complete: answer.complete }),
          );
        }).on("error", reject);
      },
    );

    const outcome = await cut;

    expect(outcome.first).toContain("data: first");
    expect(outcome.complete).toBe(false);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const heldConnect = () => {
    const held = {
      onStopped: () => {},
      addr: "",
      listener: { close: vi.fn(async () => {}) },
      resolve: (_listener: unknown) => {},
    };
    const connect = vi.fn(
      (args: { addr: string; onStopped: () => void }) =>
        new Promise((resolve) => {
          held.onStopped = args.onStopped;
          held.addr = args.addr;
          held.resolve = resolve;
        }),
    );
    return { held, connect: connect as never };
  };

  const heartbeatsAfter = async (ms: number) => {
    const before = platform.tunnelCalls.filter((c) => c === "heartbeat").length;
    await new Promise((resolve) => setTimeout(resolve, ms));
    return (
      platform.tunnelCalls.filter((c) => c === "heartbeat").length - before
    );
  };

  it("releases a listener that arrives after the platform stopped the tunnel, and never activates", async () => {
    const { held, connect } = heldConnect();
    const opening = openTunnel({ ...options(connect) });
    await vi.waitFor(() => expect(held.addr).not.toBe(""));

    held.onStopped();
    held.resolve(held.listener);

    await expect(opening).rejects.toMatchObject({ code: "TUNNEL_STOPPED" });
    expect(held.listener.close).toHaveBeenCalledTimes(1);
    expect(platform.tunnelCalls).not.toContain("activate");
    expect(platform.tunnelCalls).toContain("close");
    await expect(fetch(`http://${held.addr}/`)).rejects.toThrow();
    expect(await heartbeatsAfter(1_500)).toBe(0);
  });

  it("abandons a pending activation when the platform stops the tunnel", async () => {
    platform.tunnelHangs.add("activate");
    const listener = { close: vi.fn(async () => {}) };
    let stop = () => {};
    const opening = openTunnel(
      options(
        vi.fn(async (args: { onStopped: () => void }) => {
          stop = args.onStopped;
          return listener;
        }) as never,
      ),
    );
    await vi.waitFor(() => expect(platform.tunnelCalls).toContain("activate"));

    const started = Date.now();
    stop();

    await expect(opening).rejects.toMatchObject({ code: "TUNNEL_STOPPED" });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(listener.close).toHaveBeenCalledTimes(1);
    expect(await heartbeatsAfter(1_500)).toBe(0);
  });

  it("gives up on an ngrok connect that never finishes, and closes it if it turns up later", async () => {
    const { held, connect } = heldConnect();

    await expect(
      openTunnel({ ...options(connect), connectTimeoutMs: 200 }),
    ).rejects.toMatchObject({ code: "TUNNEL_CONNECT_TIMEOUT" });
    expect(platform.tunnelCalls).toEqual(["create", "close"]);
    await expect(fetch(`http://${held.addr}/`)).rejects.toThrow();

    held.resolve(held.listener);
    await vi.waitFor(() => expect(held.listener.close).toHaveBeenCalled());
  });

  it("gives up on an activation that never answers", async () => {
    platform.tunnelHangs.add("activate");
    const listener = { close: vi.fn(async () => {}) };

    await expect(
      openTunnel({
        ...options(vi.fn(async () => listener) as never),
        activateTimeoutMs: 300,
      }),
    ).rejects.toThrow();
    expect(listener.close).toHaveBeenCalled();
    expect(platform.tunnelCalls.at(-1)).toBe("close");
    expect(await heartbeatsAfter(1_500)).toBe(0);
  });

  it("fails within bounds when listening fails and the half-open session never closes", async () => {
    const original = new Error("ERR_NGROK_8012");
    ngrokSdk.state.listenFails = original;
    ngrokSdk.state.closeHangs = true;
    const started = Date.now();

    await expect(openTunnel({ ...options(), connect: undefined })).rejects.toBe(
      original,
    );

    expect(Date.now() - started).toBeLessThan(6_000);
    expect(ngrokSdk.state.closed).toBe(1);
    const addr = ngrokSdk.state.forwardsTo.replace("http://", "");
    await expect(fetch(`http://${addr}/`)).rejects.toThrow();
    expect(platform.tunnelCalls).toEqual(["create", "close"]);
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
