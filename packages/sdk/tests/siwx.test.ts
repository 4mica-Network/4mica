import {
  parseSIWxHeader,
  validateSIWxMessage,
  verifySIWxSignature,
} from "@x402/extensions/sign-in-with-x";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_HEADER, signInHeader } from "@/auth/siwx";
import { Client } from "@/client";
import { ConfigError } from "@/errors";
import { FourMica } from "@/facade";
import { fakeClient } from "./helpers/facade";

const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const SITE = "https://api.example.com";

/** What an x402 seller at `origin` makes of the header. */
async function seller(header: string, origin = SITE) {
  const payload = parseSIWxHeader(header);
  const valid = await validateSIWxMessage(payload, new URL(origin));
  return valid.isValid ? verifySIWxSignature(payload) : valid;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("signInHeader", () => {
  it.each([
    "https://api.example.com",
    "http://127.0.0.1:8787",
    "http://localhost:8787",
    "http://gateway:8787",
  ])("passes x402's own checks at %s", async (origin) => {
    const header = await signInHeader(account, `${origin}/base?x=1`);
    expect(await seller(header, origin)).toEqual({
      isValid: true,
      payer: account.address,
    });
  });

  it("is refused by any other site", async () => {
    const header = await signInHeader(account, SITE);
    expect(await seller(header, "https://evil.example")).toMatchObject({
      isValid: false,
    });
  });

  it("passes at a seller whose clock is a little behind", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const header = await signInHeader(account, SITE);
    vi.setSystemTime(Date.now() - 20_000);
    expect(await seller(header)).toMatchObject({ isValid: true });
  });

  it("refuses a url that is not http(s)", async () => {
    await expect(signInHeader(account, "ftp://x")).rejects.toThrow(ConfigError);
  });
});

describe("FourMica.fetch with signIn", () => {
  const signMessage = vi.fn(account.signMessage);
  const fetchFn = vi.fn(async (_request: Request) => new Response("ok"));
  const headers = () =>
    fetchFn.mock.calls.map(([request]) => request.headers.get(SIGN_IN_HEADER));
  let client: FourMica;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(Client, "connect").mockResolvedValue(fakeClient().asClient);
    client = await FourMica.connect({
      signer: { ...account, signMessage },
      network: "base-sepolia",
      fetch: fetchFn as unknown as typeof fetch,
    });
  });

  it("signs the first request, and only when asked", async () => {
    await client.fetch(`${SITE}/data`, { signIn: true });
    await client.fetch(`${SITE}/data`);
    const [asked, other] = headers();
    expect(await seller(asked ?? "")).toMatchObject({ isValid: true });
    expect(parseSIWxHeader(asked ?? "").chainId).toBe("eip155:84532");
    expect(other).toBeNull();
  });

  it("keeps a header the caller wrote", async () => {
    await client.fetch(SITE, {
      signIn: true,
      headers: { [SIGN_IN_HEADER]: "mine" },
    });
    expect(headers()).toEqual(["mine"]);
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("reuses a signature while the seller accepts it, then signs again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const call = () => client.fetch(SITE, { signIn: true });
    await Promise.all([call(), call()]);
    vi.advanceTimersByTime(3.9 * 60_000);
    await call();
    expect(signMessage).toHaveBeenCalledOnce();
    expect(await seller(headers()[2] ?? "")).toMatchObject({ isValid: true });

    vi.advanceTimersByTime(60_000);
    await call();
    expect(signMessage).toHaveBeenCalledTimes(2);
    expect(await seller(headers()[3] ?? "")).toMatchObject({ isValid: true });
  });

  it("signs for each site separately", async () => {
    const other = "https://other.example";
    await client.fetch(SITE, { signIn: true });
    await client.fetch(other, { signIn: true });
    expect(await seller(headers()[1] ?? "", other)).toMatchObject({
      isValid: true,
    });
  });

  it("signs again after a signature that failed", async () => {
    signMessage.mockRejectedValueOnce(new Error("signer is offline"));
    await expect(client.fetch(SITE, { signIn: true })).rejects.toThrow(
      "signer is offline",
    );
    expect(fetchFn).not.toHaveBeenCalled();
    await client.fetch(SITE, { signIn: true });
    expect(headers()[0]).not.toBeNull();
  });
});
