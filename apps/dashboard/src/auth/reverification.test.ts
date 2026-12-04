import { describe, expect, it } from "vitest";
import { reverificationLevel } from "./useSecurityBridges";

const user = (
  over: Partial<{
    passwordEnabled: boolean;
    passkeys: unknown[];
    twoFactorEnabled: boolean;
  }> = {},
) => ({
  passwordEnabled: false,
  passkeys: [],
  twoFactorEnabled: false,
  ...over,
});

describe("reverificationLevel", () => {
  it("asks for a fresh sign-in when Clerk has no factor to verify", () => {
    expect(reverificationLevel(user())).toBeNull();
    expect(reverificationLevel(user({ twoFactorEnabled: true }))).toBeNull();
    expect(reverificationLevel(null)).toBeNull();
  });

  it("verifies the first factor when there is no second one", () => {
    expect(reverificationLevel(user({ passwordEnabled: true }))).toBe(
      "first_factor",
    );
    expect(reverificationLevel(user({ passkeys: [{}] }))).toBe("first_factor");
  });

  it("verifies both factors when the user has a second one", () => {
    expect(
      reverificationLevel(
        user({ passwordEnabled: true, twoFactorEnabled: true }),
      ),
    ).toBe("multi_factor");
  });
});
