import type { OrgRole, Prisma } from "@4mica/db";
import { type CustomRoleGrant, can, type Permission } from "./permissions";

export const lockPermission = async (
  tx: Prisma.TransactionClient,
  orgId: string,
  userId: string,
  permission: Permission,
): Promise<boolean> => {
  const [member] = await tx.$queryRaw<
    { role: OrgRole; customRoleId: string | null; suspended: boolean }[]
  >`SELECT m.role::text AS role, m.custom_role_id AS "customRoleId", m.suspended_at IS NOT NULL AS suspended FROM memberships m JOIN organizations o ON o.id = m.organization_id WHERE m.organization_id = ${orgId} AND m.user_id = ${userId} AND o.deleted_at IS NULL FOR SHARE OF m`;
  if (!member || member.suspended) {
    return false;
  }
  const [custom] = member.customRoleId
    ? await tx.$queryRaw<
        CustomRoleGrant[]
      >`SELECT id, permissions FROM custom_roles WHERE id = ${member.customRoleId} AND deleted_at IS NULL FOR SHARE`
    : [];
  return can({ role: member.role, custom: custom ?? null }, permission);
};
