import type { OrgRole } from "@4mica/db";
import { vi } from "vitest";

export const ORG_ID = "019fce62-0000-7000-8000-0000000000a1";
export const OTHER_ORG_ID = "019fce62-0000-7000-8000-0000000000b2";
export const SANDBOX_ENV_ID = "019fce62-0000-7000-8000-0000000000e1";
export const PRODUCTION_ENV_ID = "019fce62-0000-7000-8000-0000000000e2";

export const membershipRow = (
  role: OrgRole = "OWNER",
  orgId: string = ORG_ID,
  personal = true,
) => ({ role, organization: { id: orgId, personal } });

const ENVIRONMENT_IDS = {
  SANDBOX: SANDBOX_ENV_ID,
  PRODUCTION: PRODUCTION_ENV_ID,
} as const;

export const tenancyMocks = () => ({
  membership: { findFirst: vi.fn(), create: vi.fn() },
  auditLog: { create: vi.fn() },
  environment: { findUnique: vi.fn() },
});

export interface TenancyMocks {
  membership: { findFirst: ReturnType<typeof vi.fn> };
  auditLog: { create: ReturnType<typeof vi.fn> };
  environment?: { findUnique: ReturnType<typeof vi.fn> };
}

export const actAs = (
  mocks: TenancyMocks,
  role: OrgRole = "OWNER",
  orgId: string = ORG_ID,
) => {
  mocks.membership.findFirst.mockReset();
  mocks.membership.findFirst.mockImplementation(
    async ({ where }: { where: { organization?: { id?: string } } }) => {
      const requested = where.organization?.id;
      return requested === undefined || requested === orgId
        ? membershipRow(role, orgId)
        : null;
    },
  );
  mocks.auditLog.create.mockReset();
  mocks.auditLog.create.mockResolvedValue({ id: "audit" });

  if (mocks.environment) {
    mocks.environment.findUnique.mockReset();
    mocks.environment.findUnique.mockImplementation(
      async ({
        where,
      }: {
        where: {
          organizationId_kind: {
            organizationId: string;
            kind: keyof typeof ENVIRONMENT_IDS;
          };
        };
      }) =>
        where.organizationId_kind.organizationId === orgId
          ? { id: ENVIRONMENT_IDS[where.organizationId_kind.kind] }
          : null,
    );
  }
};

interface MemberRow {
  role: OrgRole;
  suspendedAt?: Date | null;
  customRole?: {
    id: string;
    permissions: string[];
    deletedAt: Date | null;
  } | null;
}

type Lookup<T> = (args: unknown) => Promise<T>;

export const accessLockRows = async (
  mocks: { membership: { findFirst: ReturnType<typeof vi.fn> } },
  strings: TemplateStringsArray,
  values: unknown[],
): Promise<unknown[] | null> => {
  const sql = strings.join("?");
  if (sql.includes("FROM memberships m")) {
    const [orgId, userId] = values as [string, string];
    const row = await (
      mocks.membership.findFirst as unknown as Lookup<MemberRow | null>
    )({ where: { userId, organization: { id: orgId, deletedAt: null } } });
    return row
      ? [
          {
            role: row.role,
            customRoleId: row.customRole?.id ?? null,
            suspended: Boolean(row.suspendedAt),
          },
        ]
      : [];
  }
  if (sql.includes("FROM custom_roles")) {
    const [id] = values as [string];
    const last = (await mocks.membership.findFirst.mock.results.at(-1)
      ?.value) as MemberRow | null;
    const custom = last?.customRole;
    return custom && custom.id === id && custom.deletedAt === null
      ? [{ id: custom.id, permissions: custom.permissions }]
      : [];
  }
  return null;
};
