import { describe, expect, it } from "vitest";
import { accountLabel } from "./platform.js";

const user = { id: "user-1", email: null, name: "", username: null };

describe("naming the account", () => {
  it("prefers the email, then the username, then the name", () => {
    expect(
      accountLabel({ ...user, email: "ada@example.com", username: "ada" }),
    ).toBe("ada@example.com");
    expect(accountLabel({ ...user, username: "ada", name: "Ada" })).toBe("ada");
    expect(accountLabel({ ...user, name: "Ada" })).toBe("Ada");
  });

  it("skips a name that is empty, rather than printing nothing", () => {
    expect(
      accountLabel({ ...user, email: "", username: "", name: "Ada" }),
    ).toBe("Ada");
    expect(accountLabel({ ...user, email: "", username: "" })).toBe("user-1");
  });
});
