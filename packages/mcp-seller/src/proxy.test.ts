import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { costReporter, proxyClient } from "./proxy.js";

const fetched = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetched);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetched.mockReset();
});

describe("proxyClient", () => {
  it("answers with a failed call when the proxy is unreachable, so the buyer is refunded", async () => {
    fetched.mockRejectedValue(new Error("ECONNREFUSED"));
    const call = proxyClient({
      baseUrl: "http://proxy",
      token: "t",
      provider: "x",
      timeoutMs: 1000,
    });

    const result = await call({
      method: "POST",
      path: "/mcp",
      payer: "0x1",
      maxCost: 1,
    });

    expect(result).toMatchObject({ ok: false, status: 502 });
  });
});

describe("costReporter", () => {
  const report = costReporter({ baseUrl: "http://proxy", token: "t" });

  it("retries until the proxy takes the cost", async () => {
    fetched
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const done = report("id", 5000);
    await vi.runAllTimersAsync();
    await done;

    expect(fetched).toHaveBeenCalledTimes(3);
    expect(fetched).toHaveBeenLastCalledWith(
      "http://proxy/invocations/id/cost",
      expect.objectContaining({ method: "POST", body: '{"cost":5000}' }),
    );
    expect(console.error).not.toHaveBeenCalled();
  });

  it("does not retry a refusal", async () => {
    fetched.mockResolvedValue(new Response("no", { status: 409 }));

    await report("id", 5000);

    expect(fetched).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalled();
  });
});
