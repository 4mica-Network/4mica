import type { Permission } from "@stores/organization/type";
import { describe, expect, it } from "vitest";
import type { WorkspaceMode } from "@/hooks/useWorkspaceMode";
import {
  firstSettingsPath,
  isPathVisible,
  NAV_SECTIONS,
  type NavSection,
  resolveNav,
  SETTINGS_SECTIONS,
  settingsPathFor,
} from "./nav";

const PERSONAL: WorkspaceMode = {
  personal: true,
  canManageOrg: true,
  hasTeamOrganizations: false,
};

const OWNER: WorkspaceMode = {
  personal: false,
  canManageOrg: true,
  hasTeamOrganizations: true,
};

const DEVELOPER: WorkspaceMode = {
  ...OWNER,
  canManageOrg: false,
};

const everything = () => true;

const labels = (sections: NavSection[]) =>
  sections.flatMap((section) => section.items.map((item) => item.labelKey));

describe("navigation in a personal workspace", () => {
  it("shows Spending limits and Alerts for finance", () => {
    const finance = resolveNav(NAV_SECTIONS, PERSONAL, everything).find(
      (section) => section.titleKey === "nav.section.finance",
    );

    expect(finance?.items.map((item) => item.labelKey)).toEqual([
      "nav.spendingLimits",
      "nav.alerts",
    ]);
    expect(finance?.items.map((item) => item.to)).toEqual([
      "/finance/policies",
      "/finance/alerts",
    ]);
  });

  it("keeps only the personal settings", () => {
    expect(labels(resolveNav(SETTINGS_SECTIONS, PERSONAL, everything))).toEqual(
      [
        "nav.profile",
        "nav.account",
        "nav.business",
        "nav.notifications",
        "nav.plans",
        "nav.compliance",
        "nav.developer",
      ],
    );
  });

  it.each([
    "/settings/team",
    "/settings/roles",
    "/settings/governance",
    "/settings/security",
    "/settings/sso",
    "/settings/scim",
    "/settings/audit-streams",
    "/settings/security-checkup",
    "/settings/audit-log",
  ])("hides %s", (path) => {
    expect(isPathVisible(path, PERSONAL)).toBe(false);
  });

  it.each([
    "/",
    "/finance/policies",
    "/settings/general",
    "/settings/developer",
    "/agents/agt_1",
  ])("keeps %s", (path) => {
    expect(isPathVisible(path, PERSONAL)).toBe(true);
  });
});

describe("navigation in an organization", () => {
  it("shows the full finance section", () => {
    const finance = resolveNav(NAV_SECTIONS, OWNER, everything).find(
      (section) => section.titleKey === "nav.section.finance",
    );

    expect(finance?.items.map((item) => item.labelKey)).toEqual([
      "nav.policies",
      "nav.alerts",
    ]);
  });

  it("lists the organization, then security, and no personal pages", () => {
    const sections = resolveNav(SETTINGS_SECTIONS, OWNER, everything);

    expect(sections.map((section) => section.titleKey)).toEqual([
      "nav.section.organization",
      "nav.section.security",
    ]);
    expect(sections[0]?.items.map((item) => item.labelKey)).toEqual([
      "nav.account",
      "nav.team",
      "nav.business",
      "nav.plans",
      "nav.compliance",
      "nav.developer",
    ]);
    expect(sections[1]?.items.map((item) => item.labelKey)).toEqual([
      "nav.securityPolicies",
      "nav.domainsSso",
      "nav.roles",
      "nav.scim",
      "nav.auditLog",
      "nav.auditStreams",
      "nav.securityCheckup",
      "nav.governance",
    ]);
  });

  it("keeps each security page behind its permission", () => {
    const allowed = new Set<Permission>(["audit.read"]);
    const security = resolveNav(SETTINGS_SECTIONS, OWNER, (permission) =>
      allowed.has(permission),
    ).find((section) => section.titleKey === "nav.section.security");

    expect(security?.items.map((item) => item.to)).toEqual([
      "/settings/audit-log",
      "/settings/audit-streams",
    ]);
  });

  it("drops the security section when no page is allowed", () => {
    const sections = resolveNav(SETTINGS_SECTIONS, OWNER, () => false);

    expect(sections.map((section) => section.titleKey)).not.toContain(
      "nav.section.security",
    );
  });

  it("hides security from a developer", () => {
    const keys = labels(resolveNav(SETTINGS_SECTIONS, DEVELOPER, everything));

    expect(keys).not.toContain("nav.securityPolicies");
    expect(keys).toContain("nav.team");
    expect(isPathVisible("/settings/audit-log", DEVELOPER)).toBe(false);
    expect(isPathVisible("/settings/team", DEVELOPER)).toBe(true);
  });

  it("hides a page whose permission is missing", () => {
    expect(isPathVisible("/settings/compliance", OWNER, () => false)).toBe(
      false,
    );
    expect(isPathVisible("/settings/compliance", OWNER, everything)).toBe(true);
    expect(isPathVisible("/settings/plans", OWNER, () => false)).toBe(true);
  });

  it("keeps the account owner's pages out of an organization", () => {
    expect(isPathVisible("/settings/profile", OWNER)).toBe(false);
    expect(isPathVisible("/settings/notifications", OWNER)).toBe(false);
    expect(isPathVisible("/settings/profile", PERSONAL)).toBe(true);
    expect(isPathVisible("/settings/notifications", PERSONAL)).toBe(true);
  });
});

describe("settings landing page", () => {
  it("opens the organization's General page in a team", () => {
    expect(firstSettingsPath(OWNER, everything)).toBe("/settings/general");
    expect(firstSettingsPath(DEVELOPER, () => false)).toBe("/settings/general");
  });

  it("opens the profile in a personal workspace", () => {
    expect(firstSettingsPath(PERSONAL, everything)).toBe("/settings/profile");
  });

  it("keeps a page that exists in the next workspace", () => {
    expect(settingsPathFor("/settings/developer", PERSONAL, everything)).toBe(
      "/settings/developer",
    );
    expect(settingsPathFor("/settings/audit-log", OWNER, everything)).toBe(
      "/settings/audit-log",
    );
  });

  it("falls back to the next workspace's first page", () => {
    expect(settingsPathFor("/settings/profile", OWNER, everything)).toBe(
      "/settings/general",
    );
    expect(settingsPathFor("/settings/team", PERSONAL, everything)).toBe(
      "/settings/profile",
    );
    expect(settingsPathFor("/settings/audit-log", DEVELOPER, everything)).toBe(
      "/settings/general",
    );
    expect(
      settingsPathFor(
        "/settings/audit-log",
        OWNER,
        (permission) => permission !== "audit.read",
      ),
    ).toBe("/settings/general");
    expect(settingsPathFor("/settings", OWNER, everything)).toBe(
      "/settings/general",
    );
  });
});
