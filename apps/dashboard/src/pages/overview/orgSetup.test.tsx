import { INITIAL_STATE as ORGANIZATION_INITIAL_STATE } from "@stores/organization/reducer";
import type { OrganizationSummary } from "@stores/organization/type";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { createStore } from "redux";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";

const { getInvitations } = vi.hoisted(() => ({ getInvitations: vi.fn() }));

vi.mock("@api/organization", () => ({ getInvitations }));

const { OrgSetupCard } = await import("./OrgSetupCard");
const { setupDismissKey, setupSteps } = await import("./setupSteps");

const organization = (
  over: Partial<OrganizationSummary> = {},
): OrganizationSummary => ({
  id: "acme",
  handle: "acme",
  name: "Acme",
  avatarUrl: null,
  personal: false,
  role: "OWNER",
  permissions: ["members.manage"],
  memberCount: 1,
  createdAt: "2026-11-01T00:00:00.000Z",
  ...over,
});

const done = (steps: ReturnType<typeof setupSteps>) =>
  Object.fromEntries(steps.map((step) => [step.id, step.done]));

const base = { memberCount: 1, invitationCount: 0 };

describe("organization setup steps", () => {
  it("starts with nothing done", () => {
    expect(done(setupSteps(base))).toEqual({ invite: false });
  });

  it("counts a teammate or a pending invitation as inviting the team", () => {
    expect(done(setupSteps({ ...base, memberCount: 2 })).invite).toBe(true);
    expect(done(setupSteps({ ...base, invitationCount: 1 })).invite).toBe(true);
  });

  it("links the step to the page that completes it", () => {
    expect(setupSteps(base).map((step) => step.to)).toEqual([
      "/settings/team?invite=1",
    ]);
  });
});

const renderCard = (org: OrganizationSummary) => {
  const state = {
    organization: {
      ...ORGANIZATION_INITIAL_STATE,
      items: [org],
      activeId: org.id,
      status: "loaded" as const,
    },
  };
  return render(
    <Provider store={createStore(() => state)}>
      <MemoryRouter>
        <OrgSetupCard />
      </MemoryRouter>
    </Provider>,
  );
};

describe("organization setup card", () => {
  beforeEach(() => {
    localStorage.clear();
    getInvitations.mockReset();
    getInvitations.mockResolvedValue({ items: [] });
  });

  it("shows the steps to an owner of a new organization", () => {
    renderCard(organization());

    expect(screen.getByText("Set up your organization")).toBeInTheDocument();
    expect(screen.getByText("0 of 1 done")).toBeInTheDocument();
    expect(screen.getByTestId("org-setup-invite")).toHaveAttribute(
      "href",
      "/settings/team?invite=1",
    );
  });

  it("disappears once an invitation is pending", async () => {
    getInvitations.mockResolvedValue({ items: [{ id: "inv_1" }] });
    renderCard(organization());

    await waitFor(() => expect(screen.queryByTestId("org-setup")).toBeNull());
  });

  it("stays hidden from a developer and in a personal workspace", () => {
    const { unmount } = renderCard(organization({ role: "DEVELOPER" }));
    expect(screen.queryByTestId("org-setup")).toBeNull();
    unmount();

    renderCard(organization({ personal: true }));
    expect(screen.queryByTestId("org-setup")).toBeNull();
  });

  it.each([
    "DEVELOPER",
    "VIEWER",
    "FINANCE",
  ] as const)("stays hidden from a newly invited %s", (role) => {
    renderCard(organization({ role, memberCount: 2 }));

    expect(screen.queryByTestId("org-setup")).toBeNull();
    expect(getInvitations).not.toHaveBeenCalled();
  });

  it("stays hidden once the team has a second member", () => {
    renderCard(organization({ memberCount: 2 }));

    expect(screen.queryByTestId("org-setup")).toBeNull();
  });

  it("remembers a dismissal for that organization only", () => {
    const { unmount } = renderCard(organization());
    fireEvent.click(screen.getByTestId("org-setup-dismiss"));

    expect(screen.queryByTestId("org-setup")).toBeNull();
    expect(localStorage.getItem(setupDismissKey("acme"))).toBe("1");
    unmount();

    renderCard(organization());
    expect(screen.queryByTestId("org-setup")).toBeNull();
    renderCard(organization({ id: "globex" }));
    expect(screen.getByTestId("org-setup")).toBeInTheDocument();
  });
});
