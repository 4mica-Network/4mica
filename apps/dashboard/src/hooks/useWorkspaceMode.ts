import { useAppSelector } from "@stores/hooks";
import type { RootState } from "@stores/index";
import {
  selectActiveOrganization,
  selectOrganizations,
} from "@stores/organization/selector";
import {
  ORGANIZATION_ROLE,
  type OrganizationSummary,
} from "@stores/organization/type";
import { shallowEqual } from "react-redux";

export interface WorkspaceMode {
  personal: boolean;
  canManageOrg: boolean;
  hasTeamOrganizations: boolean;
}

const ORG_MANAGERS = new Set<string>([
  ORGANIZATION_ROLE.OWNER,
  ORGANIZATION_ROLE.ADMIN,
]);

export const workspaceModeFor = (
  organization: OrganizationSummary | null,
  organizations: OrganizationSummary[],
): WorkspaceMode => ({
  personal: Boolean(organization?.personal),
  canManageOrg: !organization || ORG_MANAGERS.has(organization.role),
  hasTeamOrganizations: organizations.some((item) => !item.personal),
});

export const selectWorkspaceMode = (state: RootState): WorkspaceMode =>
  workspaceModeFor(selectActiveOrganization(state), selectOrganizations(state));

export const useWorkspaceMode = (): WorkspaceMode =>
  useAppSelector(selectWorkspaceMode, shallowEqual);
