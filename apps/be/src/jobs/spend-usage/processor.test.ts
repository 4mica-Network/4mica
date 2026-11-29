import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@4mica/db", () => ({
  prisma: {},
  Prisma: { sql: vi.fn(), join: vi.fn() },
  disconnect: vi.fn(),
}));

const { recentMonths, runSpendUsageVerification } = await import("./processor");

const NOW = new Date("2026-12-01T00:30:00Z");
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const unit = (orgId: string) => ({
  orgId,
  network: "BASE_SEPOLIA" as const,
  assetAddress: null,
  month: new Date("2026-12-01T00:00:00Z"),
});

describe("spend usage verification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("checks the month that just ended and the current one", () => {
    expect(recentMonths(NOW)).toEqual([
      new Date("2026-11-01T00:00:00Z"),
      new Date("2026-12-01T00:00:00Z"),
    ]);
  });

  it("reports drift as a metric, repairs by default and keeps going past a failure", async () => {
    const verify = vi
      .fn()
      .mockResolvedValueOnce({ unit: unit("a"), counters: [], payments: 0 })
      .mockResolvedValueOnce({
        unit: unit("b"),
        counters: [{ scope: "ORGANIZATION" }],
        payments: 2,
      })
      .mockRejectedValueOnce(new Error("down"));

    const summary = await runSpendUsageVerification({
      logger,
      now: () => NOW,
      months: [unit("a").month],
      units: async () => [unit("a"), unit("b"), unit("c")],
      verify,
    });

    expect(verify.mock.calls.map(([, options]) => options)).toEqual([
      { repair: true },
      { repair: true },
      { repair: true },
    ]);
    expect(summary).toEqual({
      units: 3,
      drifted: 1,
      counters: 1,
      payments: 2,
      failed: 1,
      repaired: true,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      "spend usage: drift",
      expect.objectContaining({ metric: "spend_usage_drift", orgId: "b" }),
    );
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it("only reports when asked not to repair", async () => {
    const verify = vi.fn(async () => ({
      unit: unit("a"),
      counters: [],
      payments: 0,
    }));
    await runSpendUsageVerification({
      logger,
      now: () => NOW,
      repair: false,
      months: [unit("a").month],
      units: async () => [unit("a")],
      verify,
    });
    expect(verify).toHaveBeenCalledWith(unit("a"), { repair: false });
    expect(logger.info).toHaveBeenCalledWith(
      "spend usage: verified",
      expect.objectContaining({ metric: "spend_usage_verification" }),
    );
  });
});
