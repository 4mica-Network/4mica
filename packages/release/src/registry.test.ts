import { describe, expect, it, vi } from "vitest";
import { isPublished } from "./registry.ts";
import { type Target, targets } from "./targets.ts";

const target = (name: string) => targets.find((t) => t.name === name) as Target;

const fetcher = (status: number, body: unknown = {}) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe("isPublished", () => {
  it("asks npm for the exact scoped version", async () => {
    const fetch = fetcher(200);
    expect(await isPublished(target("@4mica/sdk"), "2.3.0", fetch)).toBe(true);
    expect(fetch).toHaveBeenCalledWith(
      "https://registry.npmjs.org/@4mica%2fsdk/2.3.0",
    );
  });

  it("reads a 404 as not published", async () => {
    expect(
      await isPublished(target("@4mica/sdk-python"), "9.9.9", fetcher(404)),
    ).toBe(false);
  });

  it("asks PyPI and crates.io under their own names", async () => {
    const fetch = fetcher(404);
    await isPublished(target("@4mica/x402-python"), "2.2.1", fetch);
    await isPublished(target("@4mica/sdk-rust"), "2.3.0", fetch);
    expect(fetch.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      "https://pypi.org/pypi/4mica-x402/2.2.1/json",
      "https://crates.io/api/v1/crates/sdk-4mica/2.3.0",
    ]);
    expect((fetch.mock.calls[1] as unknown[])[1]).toMatchObject({
      headers: { "User-Agent": expect.stringContaining("4mica-release") },
    });
  });

  it("checks the image tag on GHCR with a pull token", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ token: "t" }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect(
      await isPublished(target("@4mica/facilitator"), "2.2.0", fetch, "gh"),
    ).toBe(true);
    expect(fetch.mock.calls[1]).toEqual([
      "https://ghcr.io/v2/4mica-network/facilitator-4mica/manifests/2.2.0",
      expect.objectContaining({
        method: "HEAD",
        headers: expect.objectContaining({ Authorization: "Bearer t" }),
      }),
    ]);
  });

  it("fails loudly on anything but found or not found", async () => {
    await expect(
      isPublished(target("@4mica/sdk"), "2.3.0", fetcher(503)),
    ).rejects.toThrow("answered 503");
  });
});
