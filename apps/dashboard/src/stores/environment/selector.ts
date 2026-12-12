import type { RootState } from "@stores/index";
import { selectActiveOrganizationId } from "@stores/organization/selector";
import type { Environment } from "./type";

export const selectEnvironment = (state: RootState): Environment =>
  state.environment?.environment ?? "sandbox";

export const scopeHeaders = (
  state: RootState,
): Record<string, string> | null => {
  const organizationId = selectActiveOrganizationId(state);
  if (!organizationId) {
    return null;
  }
  return {
    "X-Org-Id": organizationId,
    "X-Environment": selectEnvironment(state),
  };
};
