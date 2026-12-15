import {
  parseSIWxHeader,
  validateSIWxMessage,
  verifySIWxSignature,
} from "@x402/extensions/sign-in-with-x";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_HEADER, signInHeader } from "@/auth/siwx";
import { Client } from "@/client";
import { ConfigError, SignInRedirectError } from "@/errors";
import { FourMica } from "@/facade";
import { utf8ToBase64 } from "@/x402/base64";
import { fakeClient, SELLER, USDC } from "./helpers/facade";

const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const SITE = "https://api.example.com";

/** What an x402 seller at `origin` makes of the header. */
async function seller(header: string, origin = SITE) {
  const payload = parseSIWxHeader(header);
  const valid = await validateSIWxMessage(payload, new URL(origin));
  return valid.isValid ? verifySIWxSignature(payload) : valid;
}

/** The same, at a seller whose clock is `skew` ms ahead of this one. */
async function sellerAhead(header: string, skew: number) {
  const now = Date.now();
  vi.setSystemTime(now + skew);
  try {
    return await seller(header);
  } finally {
    vi.setSystemTime(now);
  }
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

  it.each([
    -80_000, 80_000,
  ])("passes at a seller whose clock is %i ms ahead", async (skew) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const header = await signInHeader(account, SITE);
    expect(await sellerAhead(header, skew)).toMatchObject({ isValid: true });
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
  const challenge = () =>
    new Response("{}", {
      status: 402,
      headers: {
        "PAYMENT-REQUIRED": utf8ToBase64(
          JSON.stringify({
            x402Version: 2,
            resource: { url: `${SITE}/data` },
            accepts: [
              {
                scheme: "4mica-credit",
                network: "eip155:84532",
                asset: USDC,
                amount: "10000",
                payTo: SELLER,
              },
            ],
          }),
        ),
      },
    });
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

  it("reuses a signature for two minutes, then signs again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const call = () => client.fetch(SITE, { signIn: true });
    await Promise.all([call(), call()]);
    vi.advanceTimersByTime(1.9 * 60_000);
    await call();
    expect(signMessage).toHaveBeenCalledOnce();
    for (const skew of [-80_000, 0, 80_000]) {
      expect(await sellerAhead(headers()[2] ?? "", skew)).toMatchObject({
        isValid: true,
      });
    }

    vi.advanceTimersByTime(0.2 * 60_000);
    await call();
    expect(signMessage).toHaveBeenCalledTimes(2);
    expect(await seller(headers()[3] ?? "")).toMatchObject({ isValid: true });
  });

  it("signs again for a paid retry that comes after those two minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    fetchFn.mockImplementationOnce(async () => {
      vi.advanceTimersByTime(3 * 60_000);
      return challenge();
    });
    const answer = await client.fetch(`${SITE}/data`, { signIn: true });
    expect(await answer.text()).toBe("ok");
    const [unpaid, paid] = fetchFn.mock.calls.map(([request]) => request);
    expect(unpaid.headers.has("PAYMENT-SIGNATURE")).toBe(false);
    expect(paid.headers.has("PAYMENT-SIGNATURE")).toBe(true);
    expect(headers()[1]).not.toBe(headers()[0]);
    expect(await seller(headers()[1] ?? "")).toMatchObject({ isValid: true });
  });

  it("signs for each site separately", async () => {
    const other = "https://other.example";
    await client.fetch(SITE, { signIn: true });
    await client.fetch(other, { signIn: true });
    expect(await seller(headers()[1] ?? "", other)).toMatchObject({
      isValid: true,
    });
  });

  describe("when the seller redirects", () => {
    const redirect = (location: string, status = 302) =>
      new Response(null, { status, headers: { location } });
    const endedAt = (url: string) =>
      Object.defineProperties(new Response("elsewhere"), {
        redirected: { value: true },
        url: { value: url },
      });

    it("stops before the sign-in or a payment reaches another site", async () => {
      fetchFn.mockResolvedValueOnce(redirect("https://www.example.com/data"));
      const error = await client
        .fetch(`${SITE}/data`, { signIn: true })
        .catch((thrown) => thrown);
      expect(error).toBeInstanceOf(SignInRedirectError);
      expect(error).toMatchObject({
        from: SITE,
        to: "https://www.example.com",
      });
      expect(fetchFn).toHaveBeenCalledOnce();
      expect(fetchFn.mock.calls[0][0].redirect).toBe("manual");
    });

    it("follows a redirect that stays on the site, with the body", async () => {
      fetchFn.mockResolvedValueOnce(redirect("/v2/data", 307));
      const answer = await client.fetch(`${SITE}/data`, {
        signIn: true,
        method: "POST",
        body: "hello",
      });
      expect(await answer.text()).toBe("ok");
      const followed = fetchFn.mock.calls[1][0];
      expect(followed.redirect).toBe("follow");
      expect(followed.url).toBe(`${SITE}/data`);
      expect(await followed.text()).toBe("hello");
      expect(await seller(headers()[1] ?? "")).toMatchObject({ isValid: true });
    });

    it("stops when a later hop leaves the site", async () => {
      fetchFn
        .mockResolvedValueOnce(redirect("/v2/data"))
        .mockResolvedValueOnce(endedAt("https://evil.example/data"));
      await expect(
        client.fetch(`${SITE}/data`, { signIn: true }),
      ).rejects.toMatchObject({ to: "https://evil.example" });
    });

    it("leaves a request that does not sign in alone", async () => {
      fetchFn.mockResolvedValueOnce(redirect("https://www.example.com/data"));
      const answer = await client.fetch(`${SITE}/data`);
      expect(answer.status).toBe(302);
      expect(fetchFn.mock.calls[0][0].redirect).toBe("follow");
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
