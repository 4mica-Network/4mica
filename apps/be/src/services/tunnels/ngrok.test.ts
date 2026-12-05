import { describe, expect, it, vi } from "vitest";
import { ngrokProvider } from "./ngrok";

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const fakeFetch = (routes: Record<string, () => Response>) => {
  const calls: { method: string; url: string; init: RequestInit }[] = [];
  const send = vi.fn(
    async (url: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const path = new URL(String(url)).pathname + new URL(String(url)).search;
      calls.push({ method, url: path, init: init ?? {} });
      const route = routes[`${method} ${path}`];
      return route ? route() : json(500, { msg: "unexpected" });
    },
  );
  return { send: send as unknown as typeof fetch, calls };
};

describe("ngrokProvider", () => {
  it("reserves the domain, then a credential that can bind only to it", async () => {
    const { send, calls } = fakeFetch({
      "POST /reserved_domains": () =>
        json(201, { id: "rd_1", domain: "tabc.ngrok.app" }),
      "POST /credentials": () => json(201, { id: "cr_1", token: "authtoken" }),
    });
    const ngrok = ngrokProvider("key", send);

    expect(
      await ngrok.reserveDomain("tabc.ngrok.app", "4mica tunnel t1"),
    ).toEqual({ id: "rd_1", domain: "tabc.ngrok.app" });
    expect(
      await ngrok.createCredential("tabc.ngrok.app", "4mica tunnel t1"),
    ).toEqual({ id: "cr_1", authtoken: "authtoken" });
    expect(JSON.parse(String(calls[1].init.body))).toEqual({
      description: "4mica tunnel t1",
      acl: ["bind:tabc.ngrok.app"],
    });
    expect(calls[0].init.headers).toMatchObject({
      authorization: "Bearer key",
      "ngrok-version": "2",
    });
  });

  it("never releases a domain on its own when the credential cannot be made", async () => {
    const { send, calls } = fakeFetch({
      "POST /credentials": () => json(400, { msg: "bad acl" }),
    });

    await expect(
      ngrokProvider("key", send).createCredential("tabc.ngrok.app", "t"),
    ).rejects.toThrow(/400/);
    expect(calls.map((c) => c.method)).toEqual(["POST"]);
  });

  it("finds a domain or credential it made but never recorded, across pages", async () => {
    const { send } = fakeFetch({
      "GET /reserved_domains?limit=100": () =>
        json(200, {
          reserved_domains: [{ id: "rd_other", domain: "other.ngrok.app" }],
          next_page_uri:
            "https://api.ngrok.com/reserved_domains?limit=100&before_id=rd_other",
        }),
      "GET /reserved_domains?limit=100&before_id=rd_other": () =>
        json(200, {
          reserved_domains: [{ id: "rd_1", domain: "tabc.ngrok.app" }],
          next_page_uri: null,
        }),
      "GET /credentials?limit=100": () =>
        json(200, {
          credentials: [
            { id: "cr_1", description: "4mica tunnel t1" },
            { id: "cr_2", description: "4mica tunnel t10" },
          ],
        }),
    });
    const ngrok = ngrokProvider("key", send);

    expect(await ngrok.findDomain("tabc.ngrok.app")).toBe("rd_1");
    expect(await ngrok.findDomain("missing.ngrok.app")).toBeNull();
    expect(await ngrok.findCredentials("4mica tunnel t1")).toEqual(["cr_1"]);
  });

  it("fails rather than trust a list it could not read to the end", async () => {
    const { send, calls } = fakeFetch({});
    const endless = vi.fn(async (url: string | URL | Request) => {
      const before = calls.length;
      calls.push({ method: "GET", url: String(url), init: {} });
      return json(200, {
        tunnel_sessions: [],
        next_page_uri: `https://api.ngrok.com/tunnel_sessions?limit=100&before_id=ts_${before}`,
      });
    });

    await expect(
      ngrokProvider("key", endless as unknown as typeof fetch).stopSessions(
        "cr_1",
      ),
    ).rejects.toThrow(/partial list/);
    expect(calls).toHaveLength(20);
    expect(send).not.toHaveBeenCalled();
  });

  it("stops only the sessions started with the tunnel's credential, on every page", async () => {
    const { send, calls } = fakeFetch({
      "GET /tunnel_sessions?limit=100": () =>
        json(200, {
          tunnel_sessions: [
            { id: "ts_other", credential: { id: "cr_other" } },
            { id: "ts_1", credential: { id: "cr_1" } },
          ],
          next_page_uri:
            "https://api.ngrok.com/tunnel_sessions?limit=100&before_id=ts_1",
        }),
      "GET /tunnel_sessions?limit=100&before_id=ts_1": () =>
        json(200, {
          tunnel_sessions: [{ id: "ts_2", credential: { id: "cr_1" } }],
          next_page_uri: null,
        }),
      "POST /tunnel_sessions/ts_1/stop": () => json(204),
      "POST /tunnel_sessions/ts_2/stop": () => json(204),
    });

    expect(await ngrokProvider("key", send).stopSessions("cr_1")).toEqual({
      stillConnected: 0,
    });

    const stopped = calls
      .filter((c) => c.url.endsWith("/stop"))
      .map((c) => c.url);
    expect(stopped).toEqual([
      "/tunnel_sessions/ts_1/stop",
      "/tunnel_sessions/ts_2/stop",
    ]);
  });

  it("names ngrok's error code and reason", async () => {
    const { send } = fakeFetch({
      "POST /reserved_domains": () =>
        json(400, {
          error_code: "ERR_NGROK_401",
          status_code: 400,
          msg: "Only accounts on paid plans can reserve domains.\nYour account can't reserve domains.",
        }),
    });

    await expect(
      ngrokProvider("key", send).reserveDomain("tabc.ngrok.app", "t"),
    ).rejects.toMatchObject({
      code: "ERR_NGROK_401",
      message: expect.stringContaining(
        "ERR_NGROK_401 to POST /reserved_domains: Only accounts on paid plans can reserve domains.",
      ),
    });
  });

  it("reports an agent that cannot be stopped remotely as still connected", async () => {
    const { send } = fakeFetch({
      "GET /tunnel_sessions?limit=100": () =>
        json(200, {
          tunnel_sessions: [{ id: "ts_1", credential: { id: "cr_1" } }],
        }),
      "POST /tunnel_sessions/ts_1/stop": () =>
        json(400, {
          error_code: "ERR_NGROK_805",
          msg: "This ngrok agent does not support remote stopping",
        }),
    });

    await expect(
      ngrokProvider("key", send).stopSessions("cr_1"),
    ).resolves.toEqual({ stillConnected: 1 });
  });

  it("treats an already-deleted credential or domain as done", async () => {
    const { send } = fakeFetch({
      "DELETE /credentials/cr_1": () => json(404, { msg: "gone" }),
      "DELETE /reserved_domains/rd_1": () => json(404, { msg: "gone" }),
    });
    const ngrok = ngrokProvider("key", send);

    await expect(ngrok.revokeCredential("cr_1")).resolves.toBeUndefined();
    await expect(ngrok.releaseDomain("rd_1")).resolves.toBeUndefined();
  });

  it("surfaces a failed cleanup so it is retried", async () => {
    const { send } = fakeFetch({
      "DELETE /credentials/cr_1": () => json(503, { msg: "down" }),
    });

    await expect(
      ngrokProvider("key", send).revokeCredential("cr_1"),
    ).rejects.toThrow(/503/);
  });
});
