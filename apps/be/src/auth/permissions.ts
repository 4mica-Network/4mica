import type { OrgRole } from "@4mica/db";

export const PERMISSIONS = [
  "org.delete",
  "org.transfer",
  "org.update",
  "org.profile",
  "members.manage",
  "audit.read",
  "wallets.manage",
  "business.manage",
  "resources.write",
  "resources.read",
  "payments.read",
  "finance.read",
  "finance.manage",
  "governance.manage",
  "reports.export",
  "security.manage",
  "roles.manage",
  "compliance.read",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const VIEWER: readonly Permission[] = [
  "resources.read",
  "payments.read",
  "finance.read",
];

const FINANCE: readonly Permission[] = [
  ...VIEWER,
  "finance.manage",
  "reports.export",
];

const DEVELOPER: readonly Permission[] = [...VIEWER, "resources.write"];

const ADMIN: readonly Permission[] = [
  ...DEVELOPER,
  "org.update",
  "members.manage",
  "audit.read",
  "wallets.manage",
  "business.manage",
  "finance.manage",
  "reports.export",
  "compliance.read",
];

const OWNER: readonly Permission[] = [
  ...ADMIN,
  "org.profile",
  "org.delete",
  "org.transfer",
  "governance.manage",
  "security.manage",
  "roles.manage",
];

export const ROLE_PERMISSIONS: Readonly<
  Record<OrgRole, ReadonlySet<Permission>>
> = {
  OWNER: new Set(OWNER),
  ADMIN: new Set(ADMIN),
  DEVELOPER: new Set(DEVELOPER),
  VIEWER: new Set(VIEWER),
  FINANCE: new Set(FINANCE),
};

export const OWNER_ONLY_PERMISSIONS: ReadonlySet<Permission> = new Set([
  "org.profile",
  "org.delete",
  "org.transfer",
  "governance.manage",
  "security.manage",
  "roles.manage",
]);

export const ASSIGNABLE_PERMISSIONS: readonly Permission[] = PERMISSIONS.filter(
  (permission) => !OWNER_ONLY_PERMISSIONS.has(permission),
);

export interface CustomRoleGrant {
  id: string;
  permissions: readonly string[];
}

export interface RoleSubject {
  role: OrgRole;
  custom?: CustomRoleGrant | null;
}

export const can = (
  subject: OrgRole | RoleSubject,
  permission: Permission,
): boolean => {
  if (typeof subject === "string") {
    return ROLE_PERMISSIONS[subject].has(permission);
  }
  if (subject.custom && subject.role !== "OWNER") {
    return (
      !OWNER_ONLY_PERMISSIONS.has(permission) &&
      subject.custom.permissions.includes(permission)
    );
  }
  return ROLE_PERMISSIONS[subject.role].has(permission);
};

export const permissionsFor = (subject: OrgRole | RoleSubject): Permission[] =>
  PERMISSIONS.filter((permission) => can(subject, permission));

export const ROLE_RANK: Readonly<Record<OrgRole, number>> = {
  OWNER: 4,
  ADMIN: 3,
  DEVELOPER: 2,
  FINANCE: 2,
  VIEWER: 1,
};
