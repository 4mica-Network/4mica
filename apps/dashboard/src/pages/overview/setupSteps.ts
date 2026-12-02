export type SetupStepId = "invite";

export interface SetupStep {
  id: SetupStepId;
  to: string;
  done: boolean;
}

export const setupSteps = ({
  memberCount,
  invitationCount,
}: {
  memberCount: number;
  invitationCount: number;
}): SetupStep[] => [
  {
    id: "invite",
    to: "/settings/team?invite=1",
    done: memberCount > 1 || invitationCount > 0,
  },
];

export const setupDismissKey = (organizationId: string): string =>
  `4mica:org-setup:${organizationId}`;

export const readSetupDismissed = (organizationId: string): boolean => {
  try {
    return localStorage.getItem(setupDismissKey(organizationId)) === "1";
  } catch {
    return false;
  }
};

export const writeSetupDismissed = (organizationId: string): void => {
  try {
    localStorage.setItem(setupDismissKey(organizationId), "1");
  } catch {}
};
