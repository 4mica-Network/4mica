import { describe, expect, it, vi } from "vitest";
import { ngrokProvider } from "./ngrok";
import { isDefinitiveRejection, TunnelProviderError } from "./provider";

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

  const sessionApi = (
    sessions: { id: string; credential: { id: string } }[],
    stop: (id: string) => Response,
  ) => {
    const live = new Map(sessions.map((session) => [session.id, session]));
    const pages = { stops: [] as string[], lists: 0 };
    const send = vi.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        const { pathname, searchParams } = new URL(String(url));
        if ((init?.method ?? "GET") === "GET") {
          pages.lists += 1;
          const all = [...live.values()];
          const first = !searchParams.has("before_id");
          return json(200, {
            tunnel_sessions: first ? all.slice(0, 1) : all.slice(1),
            next_page_uri:
              first && all.length > 1
                ? "https://api.ngrok.com/tunnel_sessions?limit=100&before_id=p1"
                : null,
          });
        }
        const id = pathname.split("/")[2];
        pages.stops.push(id);
        return stop(id);
      },
    );
    return { send: send as unknown as typeof fetch, live, pages };
  };
  const noWait = async () => {};

  it("stops only the sessions started with the tunnel's credential, on every page, and confirms they left", async () => {
    const api = sessionApi(
      [
        { id: "ts_other", credential: { id: "cr_other" } },
        { id: "ts_1", credential: { id: "cr_1" } },
        { id: "ts_2", credential: { id: "cr_1" } },
      ],
      (id) => {
        api.live.delete(id);
        return json(204);
      },
    );

    expect(
      await ngrokProvider("key", api.send, noWait).stopSessions("cr_1"),
    ).toEqual({ requested: 2, refused: 0, remaining: 0 });
    expect(api.pages.stops).toEqual(["ts_1", "ts_2"]);
  });

  it("does not take an accepted stop as proof the session ended", async () => {
    const api = sessionApi([{ id: "ts_1", credential: { id: "cr_1" } }], () =>
      json(204),
    );
    const waits: number[] = [];

    expect(
      await ngrokProvider("key", api.send, async (ms) => {
        waits.push(ms);
      }).stopSessions("cr_1"),
    ).toEqual({ requested: 1, refused: 0, remaining: 1 });
    expect(waits).toHaveLength(5);
    expect(api.pages.lists).toBe(6);
  });

  it("counts a session that leaves a moment after the stop as ended", async () => {
    const api = sessionApi([{ id: "ts_1", credential: { id: "cr_1" } }], () =>
      json(204),
    );
    let checks = 0;

    expect(
      await ngrokProvider("key", api.send, async () => {
        checks += 1;
        if (checks === 2) api.live.delete("ts_1");
      }).stopSessions("cr_1"),
    ).toEqual({ requested: 1, refused: 0, remaining: 0 });
    expect(checks).toBe(2);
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

  it("reports an agent that refuses a remote stop as still connected", async () => {
    const api = sessionApi([{ id: "ts_1", credential: { id: "cr_1" } }], () =>
      json(400, {
        error_code: "ERR_NGROK_805",
        msg: "This ngrok agent does not support remote stopping",
      }),
    );

    await expect(
      ngrokProvider("key", api.send, noWait).stopSessions("cr_1"),
    ).resolves.toEqual({ requested: 1, refused: 1, remaining: 1 });
  });

  it("treats a session that vanished before its stop as gone", async () => {
    const api = sessionApi(
      [{ id: "ts_1", credential: { id: "cr_1" } }],
      (id) => {
        api.live.delete(id);
        return json(404, { error_code: "ERR_NGROK_404", msg: "not found" });
      },
    );

    expect(
      await ngrokProvider("key", api.send, noWait).stopSessions("cr_1"),
    ).toEqual({ requested: 1, refused: 0, remaining: 0 });
  });

  it("does not wait when nothing was connected", async () => {
    const api = sessionApi([], () => json(204));
    const wait = vi.fn(async () => {});

    expect(
      await ngrokProvider("key", api.send, wait).stopSessions("cr_1"),
    ).toEqual({ requested: 0, refused: 0, remaining: 0 });
    expect(wait).not.toHaveBeenCalled();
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

  it("lists only resources whose description marks them as 4mica's", async () => {
    const { send } = fakeFetch({
      "GET /credentials?limit=100": () =>
        json(200, {
          credentials: [
            { id: "cr_1", description: "4mica tunnel t1" },
            { id: "cr_mine", description: "my laptop" },
            { id: "cr_none" },
          ],
        }),
      "GET /reserved_domains?limit=100": () =>
        json(200, {
          reserved_domains: [
            {
              id: "rd_1",
              domain: "a.ngrok.app",
              description: "4mica tunnel t1",
            },
            { id: "rd_free", domain: "free.ngrok-free.dev", description: "" },
          ],
        }),
    });

    expect(await ngrokProvider("key", send).listOwned("4mica tunnel ")).toEqual(
      {
        credentials: [{ id: "cr_1", description: "4mica tunnel t1" }],
        domains: [{ id: "rd_1", description: "4mica tunnel t1" }],
      },
    );
  });
});

describe("isDefinitiveRejection", () => {
  it.each([
    400, 401, 402, 403, 404, 422,
  ])("treats %i as nothing created", (status) => {
    expect(isDefinitiveRejection(new TunnelProviderError("x", status))).toBe(
      true,
    );
  });

  it.each([
    408, 409, 425, 429, 500, 502, 503,
  ])("treats %i as possibly created", (status) => {
    expect(isDefinitiveRejection(new TunnelProviderError("x", status))).toBe(
      false,
    );
  });

  it("treats timeouts and network errors as possibly created", () => {
    expect(isDefinitiveRejection(new DOMException("t", "TimeoutError"))).toBe(
      false,
    );
    expect(isDefinitiveRejection(new TypeError("fetch failed"))).toBe(false);
    expect(isDefinitiveRejection(new TunnelProviderError("no status"))).toBe(
      false,
    );
  });
});
