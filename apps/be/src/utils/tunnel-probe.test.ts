import { describe, expect, it, vi } from "vitest";
import { PROBE_ANSWER, PROBE_HEADER, probeTunnel } from "./tunnel-probe";

const answer = (status: number, headers: Record<string, string> = {}) =>
  vi.fn(async () => new Response(null, { status, headers }));

describe("probeTunnel", () => {
  it("accepts only the CLI proxy's own answer", async () => {
    const send = answer(204, { [PROBE_ANSWER]: "ok" });

    expect(
      await probeTunnel("https://t.ngrok.app", "token", send as never),
    ).toBe(true);
    expect(send).toHaveBeenCalledWith(
      "https://t.ngrok.app",
      expect.objectContaining({
        headers: { [PROBE_HEADER]: "token" },
        redirect: "manual",
      }),
    );
  });

  it("does not mistake another server for the tunnel", async () => {
    expect(
      await probeTunnel("https://t.ngrok.app", "t", answer(204) as never),
    ).toBe(false);
    expect(
      await probeTunnel(
        "https://t.ngrok.app",
        "t",
        answer(200, { [PROBE_ANSWER]: "ok" }) as never,
      ),
    ).toBe(false);
  });

  it("treats a network failure as not ready", async () => {
    const send = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });

    expect(await probeTunnel("https://t.ngrok.app", "t", send as never)).toBe(
      false,
    );
  });
});
