import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type LocalProxy,
  PROBE_ANSWER,
  PROBE_HEADER,
  type ProxiedRequest,
  startProxy,
} from "./proxy.js";

const PROBE = "probe-token-0123456789";
const BINARY = randomBytes(64 * 1024);

let upstream: Server;
let upstreamPort: number;
let proxy: LocalProxy;
let logged: ProxiedRequest[];
let seen: { method?: string; url?: string; headers: Record<string, unknown> }[];
let aborted: Promise<void>;
let markAborted: () => void;

const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve((server.address() as AddressInfo).port),
    ),
  );

beforeEach(async () => {
  seen = [];
  logged = [];
  aborted = new Promise((resolve) => {
    markAborted = resolve;
  });
  upstream = createServer(async (req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/pay") {
      res.writeHead(402, {
        "payment-required": "x402 scheme=4mica-credit",
        "x-payment-response": "abc",
        "content-type": "application/json",
      });
      res.end(JSON.stringify({ accepts: [{ scheme: "4mica-credit" }] }));
      return;
    }
    if (path === "/echo") {
      const body = await text(req);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ method: req.method, url: req.url, body }));
      return;
    }
    if (path === "/binary") {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(BINARY);
      return;
    }
    if (path === "/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
      res.write("data: first\n\n");
      setTimeout(() => res.end("data: second\n\n"), 150);
      return;
    }
    if (path === "/hang") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("started");
      req.on("close", () => markAborted());
      return;
    }
    res.writeHead(204);
    res.end();
  });
  upstreamPort = await listen(upstream);
  proxy = await startProxy(
    { host: "127.0.0.1", port: upstreamPort },
    PROBE,
    (entry) => logged.push(entry),
  );
});

afterEach(async () => {
  await proxy.close();
  upstream.closeAllConnections();
  await new Promise((resolve) => upstream.close(resolve));
});

const through = (path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${proxy.port}${path}`, init);

describe("the tunnel proxy", () => {
  it("passes every method, query and body through unchanged", async () => {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      const body = method === "GET" ? undefined : `{"n":"${method}"}`;
      const res = await through("/echo?q=1&cursor=a%20b", { method, body });

      expect(await res.json()).toEqual({
        method,
        url: "/echo?q=1&cursor=a%20b",
        body: body ?? "",
      });
    }
  });

  it("keeps a 402 and its payment headers", async () => {
    const res = await through("/pay", {
      headers: { "x-payment": "signed-payload", authorization: "Bearer t" },
    });

    expect(res.status).toBe(402);
    expect(res.headers.get("payment-required")).toBe(
      "x402 scheme=4mica-credit",
    );
    expect(res.headers.get("x-payment-response")).toBe("abc");
    expect(seen[0].headers["x-payment"]).toBe("signed-payload");
    expect(seen[0].headers.authorization).toBe("Bearer t");
  });

  it("returns binary bodies byte for byte", async () => {
    const res = await through("/binary");

    expect(Buffer.from(await res.arrayBuffer()).equals(BINARY)).toBe(true);
  });

  it("streams server-sent events as they are written", async () => {
    const res = await through("/events");
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const started = Date.now();

    const first = new TextDecoder().decode((await reader.read()).value);

    expect(first).toContain("data: first");
    expect(Date.now() - started).toBeLessThan(140);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    let rest = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toContain("data: second");
  });

  it("serves concurrent requests independently", async () => {
    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        through(`/echo?i=${i}`, { method: "POST", body: String(i) }).then(
          (res) => res.json() as Promise<{ body: string }>,
        ),
      ),
    );

    expect(answers.map((answer) => answer.body)).toEqual(
      Array.from({ length: 20 }, (_, i) => String(i)),
    );
  });

  it("cancels the upstream request when the client goes away", async () => {
    const controller = new AbortController();
    const res = await through("/hang", { signal: controller.signal });
    await (res.body as ReadableStream).getReader().read();

    controller.abort();

    await expect(aborted).resolves.toBeUndefined();
  });

  it("answers the platform's probe itself, and only with the right token", async () => {
    const probed = await through("/", { headers: { [PROBE_HEADER]: PROBE } });
    const guessed = await through("/", {
      headers: { [PROBE_HEADER]: "guess" },
    });

    expect(probed.status).toBe(204);
    expect(probed.headers.get(PROBE_ANSWER)).toBe("ok");
    expect(seen).toHaveLength(1);
    expect(guessed.headers.get(PROBE_ANSWER)).toBeNull();
    expect(seen[0].headers[PROBE_HEADER]).toBeUndefined();
  });

  it("sends the local server its own host and says where the call came from", async () => {
    await through("/echo", { headers: { host: "t1.ngrok.app" } });

    expect(seen[0].headers.host).toBe(`127.0.0.1:${upstreamPort}`);
    expect(seen[0].headers["x-forwarded-proto"]).toBe("https");
  });

  it("logs no query, header or body", async () => {
    await through("/echo?token=secret-value", {
      method: "POST",
      body: "card=4242",
      headers: { authorization: "Bearer secret", "x-payment": "secret" },
    });

    expect(logged).toEqual([
      { method: "POST", path: "/echo", status: 200, ms: expect.any(Number) },
    ]);
    expect(JSON.stringify(logged)).not.toContain("secret");
  });

  it("explains a 502 when nothing listens locally", async () => {
    const dead = await startProxy({ host: "127.0.0.1", port: 1 }, PROBE);
    try {
      const res = await fetch(`http://127.0.0.1:${dead.port}/`);

      expect(res.status).toBe(502);
      expect(await res.text()).toContain("is your server running");
    } finally {
      await dead.close();
    }
  });

  it("listens on loopback only", () => {
    expect(proxy.host).toBe("127.0.0.1");
  });
});
