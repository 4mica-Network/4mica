import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cached } from "./cached.js";

describe("Cached", () => {
  const load = vi.fn<() => Promise<string>>();
  const cached = () => new Cached("value", 60_000, load);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    load.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("loads once for concurrent readers, and again once expired", async () => {
    load.mockResolvedValueOnce("old").mockResolvedValueOnce("new");
    const value = cached();

    expect(await Promise.all([value.get(), value.get()])).toEqual([
      "old",
      "old",
    ]);
    vi.advanceTimersByTime(60_000);
    expect(await value.get()).toBe("new");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps the last value through a failed reload, then tries again", async () => {
    load
      .mockResolvedValueOnce("old")
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce("new");
    const value = cached();
    await value.get();

    vi.advanceTimersByTime(60_000);
    expect(await value.get()).toBe("old");
    vi.advanceTimersByTime(30_000);
    expect(await value.get()).toBe("new");
  });

  it("recovers from a failed first load", async () => {
    load.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce("new");
    const value = cached();

    await expect(value.get()).rejects.toThrow("down");
    vi.advanceTimersByTime(30_000);
    expect(await value.get()).toBe("new");
  });
});
