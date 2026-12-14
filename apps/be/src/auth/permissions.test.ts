import { describe, expect, it } from "vitest";
import { can, permissionsFor, ROLE_RANK } from "./permissions";

describe("organization permissions", () => {
  it("ranks owner above admin above developer above viewer", () => {
    expect(ROLE_RANK.OWNER).toBeGreaterThan(ROLE_RANK.ADMIN);
    expect(ROLE_RANK.ADMIN).toBeGreaterThan(ROLE_RANK.DEVELOPER);
    expect(ROLE_RANK.DEVELOPER).toBeGreaterThan(ROLE_RANK.VIEWER);
  });

  it("gives a viewer only reads", () => {
    expect(permissionsFor("VIEWER")).toEqual([
      "resources.read",
      "payments.read",
      "finance.read",
    ]);
  });

  it("lets finance manage money without engineering or admin rights", () => {
    expect(permissionsFor("FINANCE")).toEqual([
      "resources.read",
      "payments.read",
      "finance.read",
      "finance.manage",
      "reports.export",
    ]);
    expect(can("FINANCE", "resources.write")).toBe(false);
    expect(can("FINANCE", "wallets.manage")).toBe(false);
    expect(can("FINANCE", "audit.read")).toBe(false);
    expect(can("FINANCE", "governance.manage")).toBe(false);
  });

  it("leaves the governance settings to owners", () => {
    expect(can("OWNER", "governance.manage")).toBe(true);
    expect(can("ADMIN", "governance.manage")).toBe(false);
    expect(can("ADMIN", "finance.manage")).toBe(true);
    expect(can("DEVELOPER", "finance.manage")).toBe(false);
  });

  it("lets a developer write resources but not manage the organization", () => {
    expect(permissionsFor("DEVELOPER")).toEqual([
      "resources.write",
      "resources.read",
      "payments.read",
      "finance.read",
    ]);
    expect(can("DEVELOPER", "business.manage")).toBe(false);
    expect(can("DEVELOPER", "finance.manage")).toBe(false);
    expect(can("DEVELOPER", "members.manage")).toBe(false);
  });

  it("keeps deleting and transferring the organization to owners", () => {
    expect(can("ADMIN", "members.manage")).toBe(true);
    expect(can("ADMIN", "business.manage")).toBe(true);
    expect(can("ADMIN", "org.delete")).toBe(false);
    expect(can("ADMIN", "org.transfer")).toBe(false);
    expect(can("OWNER", "org.delete")).toBe(true);
    expect(can("OWNER", "org.transfer")).toBe(true);
  });
});
