import { beforeEach, describe, expect, it, vi } from "vitest";

const { getAnonymousProfile } = vi.hoisted(() => ({
  getAnonymousProfile: vi.fn(),
}));

vi.mock("@/services/profile", () => ({ getAnonymousProfile }));

vi.mock("next/og", () => ({
  ImageResponse: class extends Response {
    constructor(_element: unknown, init: ResponseInit) {
      super("png", init);
    }
  },
}));

const { GET } = await import("./route");

const request = (username: string) =>
  GET(new Request(`https://4mica.io/api/og/${username}`), {
    params: Promise.resolve({ username }),
  });

const seconds = (header: string, directive: string): number =>
  Number(new RegExp(`${directive}=(\\d+)`).exec(header)?.[1] ?? 0);

describe("GET /api/og/[username]", () => {
  beforeEach(() => {
    getAnonymousProfile.mockReset();
  });

  it("lets the edge keep a card only minutes, since nothing purges it when a profile goes private", async () => {
    getAnonymousProfile.mockResolvedValue({
      profile: { isPublished: true, name: "Ada", username: "ada", bio: null },
    });

    const response = await request("ada");
    const cacheControl = response.headers.get("cache-control") ?? "";

    expect(response.status).toBe(200);
    expect(
      seconds(cacheControl, "s-maxage") +
        seconds(cacheControl, "stale-while-revalidate"),
    ).toBeLessThanOrEqual(600);
  });

  it("answers 404 for a profile that is not published", async () => {
    getAnonymousProfile.mockResolvedValue({
      profile: { isPublished: false, name: "Ada", username: "ada", bio: null },
    });

    expect((await request("ada")).status).toBe(404);
  });
});
