import { describe, expect, it } from "vitest";
import { readableAction, relativeTime } from "./format";

describe("audit log formatting", () => {
  it("reads an action code as a sentence", () => {
    expect(readableAction("spending_policy.created")).toBe(
      "Spending policy created",
    );
    expect(readableAction("member.role_changed")).toBe("Member role changed");
  });

  it("shows recent events relative to now and older ones as a date", () => {
    const now = Date.parse("2026-12-01T12:00:00.000Z");

    expect(relativeTime("2026-12-01T11:59:40.000Z", now)).toBe("this minute");
    expect(relativeTime("2026-12-01T09:00:00.000Z", now)).toBe("3 hours ago");
    expect(relativeTime("2026-11-30T12:00:00.000Z", now)).toBe("yesterday");
    expect(relativeTime("2026-11-01T12:00:00.000Z", now)).toMatch(/2026/);
  });
});
