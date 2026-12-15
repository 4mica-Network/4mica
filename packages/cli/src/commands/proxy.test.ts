import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FourMicaError } from "@4mica/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect } from "../core/session.js";
import { runCommand } from "../test/run.js";
import ProxyCommand, { upstreamUrl } from "./proxy.js";

const payment = {
  protocol: "x402",
  network: "eip155:84532",
  asset: { symbol: "USDC", address: "0xToken", decimals: 6 },
  amount: "0.01",
  amountRaw: 10_000n,
  payTo: "0xSeller",
};
const client = {
  fetch: vi.fn(),
  paymentFor: vi.fn(),
  close: vi.fn(async () => undefined),
};
const PAYER = "0x00000000000000000000000000000000000000a1";

vi.mock("../core/session.js", () => ({
  connect: vi.fn(async () => client),
  walletAddress: vi.fn(async () => PAYER),
}));

class SpendLimitError extends FourMicaError {}

const UPSTREAM = "https://rpc.example.com/v1";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "4mica-proxy-"));
  client.fetch.mockResolvedValue(
    new Response('{"result":"0x1"}', {
      headers: { "content-type": "application/json", "x-upstream": "1" },
    }),
  );
  client.paymentFor.mockReturnValue(payment);
});
afterEach(() => vi.clearAllMocks());

/** Starts a proxy with a 1 s idle timeout, calls `use` with its url and state file, and returns its outcome once it stops. */
async function withProxy(
  use: (url: string, stateFile: string) => Promise<void>,
  extra: string[] = [],
) {
  const stateFile = join(dir, "proxy.json");
  const run = runCommand(ProxyCommand, [
    UPSTREAM,
    "--idle-timeout",
    "1",
    "--state-file",
    stateFile,
    ...extra,
  ]);
  let url: string | undefined;
  for (let i = 0; i < 100 && !url; i++) {
    url = await readFile(stateFile, "utf8")
      .then((text) => JSON.parse(text).url as string | undefined)
      .catch(() => undefined);
    if (!url) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (!url)
    throw new Error((await run).error?.message ?? "proxy did not start");
  await use(url, stateFile);
  return run;
}

describe("upstreamUrl", () => {
  it.each([
    [
      "https://rpc.example.com",
      "/base?x=1",
      "https://rpc.example.com/base?x=1",
    ],
    ["https://rpc.example.com/v1/", "/base", "https://rpc.example.com/v1/base"],
    ["https://rpc.example.com/v1", "/", "https://rpc.example.com/v1"],
    ["https://rpc.example.com/", "/", "https://rpc.example.com/"],
    [
      "https://rpc.example.com",
      "/.//evil.com/x",
      "https://rpc.example.com//evil.com/x",
    ],
    [
      "https://rpc.example.com",
      "http://evil.com/x?y",
      "https://rpc.example.com/x?y",
    ],
  ])("%s + %s is %s", (upstream, path, expected) => {
    expect(upstreamUrl(new URL(upstream), path).href).toBe(expected);
  });
});

describe("proxy", () => {
  it("forwards each request, paid through the session, and relays the answer", async () => {
    const outcome = await withProxy(async (url, stateFile) => {
      expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual({
        pid: process.pid,
        url,
        upstream: UPSTREAM,
        address: PAYER,
        network: "base-sepolia",
      });
      const answer = await fetch(`${url}/base?x=1`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-app": "1" },
        body: '{"method":"eth_blockNumber"}',
      });
      expect(answer.status).toBe(200);
      expect(answer.headers.get("x-upstream")).toBe("1");
      expect(await answer.text()).toBe('{"result":"0x1"}');
    });

    expect(outcome.error).toBeUndefined();
    expect(outcome.stdout).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(outcome.stderr).toContain("POST /base?x=1 200, paid 0.01 USDC");
    expect(outcome.stderr).toContain("stopped: no request for 1s");
    const [target, init] = client.fetch.mock.calls[0];
    expect(String(target)).toBe("https://rpc.example.com/v1/base?x=1");
    expect(init.method).toBe("POST");
    expect(init.headers.get("x-app")).toBe("1");
    expect(init.headers.has("host")).toBe(false);
    expect(Buffer.from(init.body).toString()).toBe(
      '{"method":"eth_blockNumber"}',
    );
    expect(client.close).toHaveBeenCalledOnce();
    await expect(readFile(join(dir, "proxy.json"))).rejects.toThrow();
  });

  it("passes the spend limits to the session", async () => {
    await withProxy(async () => {}, [
      "--max",
      "0.01 USDC",
      "--total",
      "1 USDC",
    ]);
    expect(connect).toHaveBeenCalledWith(expect.anything(), {
      spend: { perPayment: ["0.01 USDC"], total: ["1 USDC"], payTo: undefined },
    });
  });

  it("signs in to the upstream only with --sign-in", async () => {
    client.fetch.mockImplementation(async () => new Response("ok"));
    const call = async (url: string) => {
      await fetch(url);
    };
    await withProxy(call);
    await withProxy(call, ["--sign-in"]);
    expect(client.fetch.mock.calls.map(([, init]) => init.signIn)).toEqual([
      undefined,
      true,
    ]);
  });

  it("answers 402 for a payment over the limits, and 502 when the upstream fails", async () => {
    await withProxy(async (url) => {
      client.fetch.mockRejectedValueOnce(
        Object.assign(new SpendLimitError("over the total"), {
          name: "SpendLimitError",
        }),
      );
      const refused = await fetch(url);
      expect(refused.status).toBe(402);
      expect(await refused.json()).toMatchObject({
        error: { code: "OVER_SPEND_LIMIT" },
      });

      client.fetch.mockRejectedValueOnce(new TypeError("fetch failed"));
      expect((await fetch(url)).status).toBe(502);
    });
  });

  it("refuses to start for a state file whose proxy still runs", async () => {
    const stateFile = join(dir, "proxy.json");
    const running = { pid: process.pid, url: "http://127.0.0.1:1" };
    await writeFile(stateFile, JSON.stringify(running));
    const { error } = await runCommand(ProxyCommand, [
      UPSTREAM,
      "--state-file",
      stateFile,
    ]);
    expect(error).toMatchObject({ code: "PROXY_RUNNING", oclif: { exit: 1 } });
    expect(connect).not.toHaveBeenCalled();
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual(running);
  });

  it("takes over a state file left by a proxy that is gone", async () => {
    await writeFile(join(dir, "proxy.json"), JSON.stringify({ pid: 999_999 }));
    const { error } = await withProxy(async () => {});
    expect(error).toBeUndefined();
  });

  it("needs --max or --yes where it may be real funds, before connecting", async () => {
    const { error } = await runCommand(ProxyCommand, [
      UPSTREAM,
      "--network",
      "base",
    ]);
    expect(error).toMatchObject({ code: "MAX_REQUIRED", oclif: { exit: 2 } });
    expect(connect).not.toHaveBeenCalled();
  });

  it("refuses an upstream that is not http(s)", async () => {
    const { error } = await runCommand(ProxyCommand, ["ftp://example.com"]);
    expect(error).toMatchObject({ code: "BAD_URL", oclif: { exit: 2 } });
  });
});
