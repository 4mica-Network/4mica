import { signInHeader } from "@4mica/sdk";
import type { Redis } from "ioredis";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createQuote,
  memoryStore,
  type QuoteOptions,
  type RedisClient,
  redisStore,
} from "../src";

const SITE = "https://rpc.example.com";
const PRICE = 1000n;
const ada = privateKeyToAccount(`0x${"11".repeat(32)}`);
const bob = privateKeyToAccount(`0x${"22".repeat(32)}`);

const signedIn = async (account = ada, site = SITE) => ({
  headers: { "sign-in-with-x": await signInHeader(account, site) },
});

/** Two free calls, two at half price, then full price. */
const tiers = ({ used }: { used: number }) =>
  used < 2 ? 0 : used < 4 ? 0.5 : 1;

const quotes = (options: Partial<QuoteOptions> = {}) =>
  createQuote({ origin: SITE, rate: tiers, ...options });

/** Edits the JSON inside a sign-in header. */
const tampered = async (change: Record<string, unknown>) => {
  const header = await signInHeader(ada, SITE);
  const message = { ...JSON.parse(atob(header)), ...change };
  return { headers: { "sign-in-with-x": btoa(JSON.stringify(message)) } };
};

afterEach(() => {
  vi.useRealTimers();
});

describe("identify", () => {
  it("names the wallet, from any kind of request", async () => {
    const request = await signedIn();
    const expected = { address: ada.address };
    expect(await quotes().identify(request)).toEqual(expected);
    expect(await quotes().identify(new Request(SITE, request))).toEqual(
      expected,
    );
  });

  it("reads a Headers object that is not the built-in one", async () => {
    const { headers } = await signedIn();
    const get = (name: string) =>
      name.toLowerCase() === "sign-in-with-x" ? headers[name as never] : null;
    const other = { get } as unknown as Headers;
    expect((await quotes().identify({ headers: other })).address).toBe(
      ada.address,
    );
  });

  it("finds the header whatever its case, or in a list", async () => {
    const value = (await signedIn()).headers["sign-in-with-x"];
    for (const headers of [
      { "SIGN-IN-WITH-X": value },
      { "Sign-In-With-X": [value] },
    ]) {
      expect((await quotes().identify({ headers })).address).toBe(ada.address);
    }
  });

  it("needs an http(s) origin", () => {
    expect(() => quotes({ origin: "localhost:4000" })).toThrow(TypeError);
  });

  it("knows nobody without a sign-in", async () => {
    expect(await quotes().identify({ headers: {} })).toEqual({});
  });

  it.each([
    ["made for another site", () => signedIn(ada, "https://evil.example")],
    ["in another wallet's name", () => tampered({ address: bob.address })],
    [
      "with a later expiry",
      () => tampered({ expirationTime: "2099-01-01T00:00:00.000Z" }),
    ],
    ["with a broken address", () => tampered({ address: "0x1" })],
    ["with a broken nonce", () => tampered({ nonce: "!" })],
    [
      "that is not base64",
      async () => ({ headers: { "sign-in-with-x": "?" } }),
    ],
  ])("refuses a sign-in %s", async (_name, request) => {
    const who = await quotes().identify(await request());
    expect(who).toEqual({ refused: expect.any(Error) });
  });

  it("refuses an old sign-in", async () => {
    const request = await signedIn();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6 * 60_000 });
    expect((await quotes().identify(request)).refused?.message).toMatch(
      /too old/,
    );
  });
});

describe("claim", () => {
  const prices = async (
    api: ReturnType<typeof quotes>,
    calls: number,
    account = ada,
  ) => {
    const request = await signedIn(account);
    const all: bigint[] = [];
    for (let i = 0; i < calls; i += 1) {
      all.push((await api.claim(request, { price: PRICE })).price);
    }
    return all;
  };

  it("prices each call by how many came before it", async () => {
    const api = quotes();
    expect(await prices(api, 5)).toEqual([0n, 0n, 500n, 500n, 1000n]);
    expect(await prices(api, 1, bob)).toEqual([0n]);
  });

  it("charges full price, and counts nothing, without a sign-in", async () => {
    const add = vi.fn();
    const quote = await quotes({ store: { add } }).claim(
      { headers: {} },
      { price: PRICE, units: 3 },
    );
    await quote.release();
    expect(quote.price).toBe(3000n);
    expect(add).not.toHaveBeenCalled();
  });

  it("prices a batch that spans tiers unit by unit", async () => {
    const quote = await quotes().claim(await signedIn(), {
      price: PRICE,
      units: 5,
    });
    expect(quote.price).toBe(2000n);
  });

  it("gives units back once, however often it is released", async () => {
    const api = quotes();
    await prices(api, 1);
    const quote = await api.claim(await signedIn(), { price: PRICE });
    await Promise.all([quote.release(), quote.release()]);
    await quote.release();
    expect(await prices(api, 2)).toEqual([0n, 500n]);
  });

  it("can be released again after the store failed", async () => {
    const add = vi.fn(memoryStore().add);
    const api = quotes({ store: { add } });
    const quote = await api.claim(await signedIn(), { price: PRICE });
    add.mockRejectedValueOnce(new Error("store is down"));
    await expect(quote.release()).rejects.toThrow("store is down");
    await quote.release();
    expect(await prices(api, 3)).toEqual([0n, 0n, 500n]);
  });

  it("does not give one free call to two requests at once", async () => {
    const api = quotes();
    const request = await signedIn();
    const all = await Promise.all(
      Array.from({ length: 10 }, () => api.claim(request, { price: PRICE })),
    );
    expect(all.filter(({ price }) => price === 0n)).toHaveLength(2);
  });

  it("runs preClaim with the wallet and the charge, before counting", async () => {
    const add = vi.fn(memoryStore().add);
    const preClaim = vi.fn(() => {
      expect(add).not.toHaveBeenCalled();
    });
    const request = await signedIn();
    const charge = { price: PRICE, units: 2 };
    const quote = await quotes({ preClaim, store: { add } }).claim(
      request,
      charge,
    );
    expect(quote).toMatchObject({ address: ada.address, price: 0n });
    expect(preClaim).toHaveBeenCalledWith({
      address: ada.address,
      request,
      ...charge,
    });
  });

  it("charges full price, and counts nothing, when preClaim throws", async () => {
    class UnknownWallet extends Error {}
    const add = vi.fn();
    const preClaim = async () => {
      throw new UnknownWallet("not one of ours");
    };
    const quote = await quotes({ preClaim, store: { add } }).claim(
      await signedIn(),
      { price: PRICE },
    );
    await quote.release();
    expect(quote).toMatchObject({ address: ada.address, price: PRICE });
    expect(quote.refused).toBeInstanceOf(UnknownWallet);
    expect(add).not.toHaveBeenCalled();
  });

  it("counts by the id preClaim returns, across wallets", async () => {
    const owners = new Map<string, string>([
      [ada.address, "user-1"],
      [bob.address, "user-1"],
    ]);
    const api = quotes({
      preClaim: async ({ address }) => owners.get(address),
    });
    expect(await prices(api, 2)).toEqual([0n, 0n]);
    expect(await prices(api, 1, bob)).toEqual([500n]);
    owners.clear();
    expect(await prices(api, 1, bob)).toEqual([0n]);
  });

  it.each([
    true,
    null,
    { id: "user-1" },
    Number.NaN,
  ])("throws when preClaim returns %o, and counts nothing", async (id) => {
    const add = vi.fn();
    const api = quotes({ preClaim: () => id as never, store: { add } });
    await expect(api.claim(await signedIn(), { price: PRICE })).rejects.toThrow(
      TypeError,
    );
    expect(add).not.toHaveBeenCalled();
  });

  it("does not run preClaim without a sign-in", async () => {
    const preClaim = vi.fn();
    await quotes({ preClaim }).claim({ headers: {} }, { price: PRICE });
    expect(preClaim).not.toHaveBeenCalled();
  });

  it("counts a wallet once, however its address is written", async () => {
    const api = quotes();
    const hex = ada.address.slice(2);
    const prices: bigint[] = [];
    for (const written of [hex, hex.toLowerCase(), hex.toUpperCase()]) {
      const request = await tampered({ address: `0x${written}` });
      prices.push((await api.claim(request, { price: PRICE })).price);
    }
    expect(prices).toEqual([0n, 0n, 500n]);
  });

  it("starts again each period", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 31, 23) });
    const api = quotes({ period: "month" });
    expect(await prices(api, 3)).toEqual([0n, 0n, 500n]);
    vi.setSystemTime(Date.UTC(2027, 0, 1));
    expect(await prices(api, 1)).toEqual([0n]);
  });

  it("rounds a small discounted price up, never to free", async () => {
    for (const rate of [0.1, 1e-9]) {
      const api = quotes({ rate: () => rate });
      const quote = await api.claim(await signedIn(), { price: 1n });
      expect(quote.price).toBe(1n);
    }
  });

  it("gives the units back when the rate is not usable", async () => {
    const add = vi.fn(memoryStore().add);
    const api = quotes({ rate: () => Number.NaN, store: { add } });
    await expect(api.claim(await signedIn(), { price: PRICE })).rejects.toThrow(
      RangeError,
    );
    expect(add.mock.calls.map(([, units]) => units)).toEqual([1, -1]);
  });

  it.each([
    0, 1.5, 1_000_001,
  ])("refuses %d units, and counts nothing", async (units) => {
    const add = vi.fn();
    const claim = quotes({ store: { add } }).claim(await signedIn(), {
      price: PRICE,
      units,
    });
    await expect(claim).rejects.toThrow(RangeError);
    expect(add).not.toHaveBeenCalled();
  });

  it("says how many units came before, if it counted the request", async () => {
    const api = quotes();
    const charge = { price: PRICE, units: 2 };
    await api.claim(await signedIn(), charge);
    expect((await api.claim(await signedIn(), charge)).used).toBe(2);
    expect((await api.claim({ headers: {} }, charge)).used).toBeUndefined();
  });
});

describe("memoryStore", () => {
  it("keeps the counts used last, up to maxKeys", async () => {
    const store = memoryStore({ maxKeys: 2 });
    await store.add("a", 1);
    await store.add("b", 1);
    await store.add("a", 1);
    await store.add("c", 1);
    expect(await store.add("a", 0)).toBe(2);
    expect(await store.add("b", 0)).toBe(0);
  });

  it("does not go below zero when a dropped count is released", async () => {
    const store = memoryStore({ maxKeys: 1 });
    await store.add("a", 1);
    await store.add("b", 1);
    expect(await store.add("a", -1)).toBe(0);
    expect(await store.add("a", 1)).toBe(1);
  });

  it("keeps counts under a period only until it ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const store = memoryStore();
    await store.add("a", 3, Date.now() + 1000);
    vi.advanceTimersByTime(1000);
    expect(await store.add("a", 1, Date.now() + 1000)).toBe(1);
  });

  it("needs a positive maxKeys", () => {
    expect(() => memoryStore({ maxKeys: 0 })).toThrow(RangeError);
  });
});

describe("redisStore", () => {
  it("takes ioredis and node-redis clients", async () => {
    const ioredis = {
      incrby: vi.fn(async () => 3),
      pexpireat: vi.fn(async () => 1),
    };
    const nodeRedis = {
      incrBy: vi.fn(async () => 3),
      pExpireAt: vi.fn(async () => 1),
    };
    for (const client of [ioredis, nodeRedis]) {
      expect(await redisStore(client, "p:").add("k", 2, 99)).toBe(3);
    }
    expect(ioredis.incrby).toHaveBeenCalledWith("p:k", 2);
    expect(ioredis.pexpireat).toHaveBeenCalledWith("p:k", 99);
    expect(nodeRedis.incrBy).toHaveBeenCalledWith("p:k", 2);
    expect(nodeRedis.pExpireAt).toHaveBeenCalledWith("p:k", 99);
  });

  it("counts nothing when the expiry cannot be set", async () => {
    let total = 0;
    const client = {
      incrby: async (_key: string, by: number) => {
        total += by;
        return total;
      },
      pexpireat: () => Promise.reject(new Error("no")),
    };
    await expect(redisStore(client).add("k", 2, 99)).rejects.toThrow("no");
    expect(total).toBe(0);
  });

  it("accepts the real ioredis type", () => {
    const typed = (client: Redis): RedisClient => client;
    expect(typed).toBeDefined();
  });
});
