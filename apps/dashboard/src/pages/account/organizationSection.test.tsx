import { INITIAL_STATE as ORGANIZATION_INITIAL_STATE } from "@stores/organization/reducer";
import type {
  OrganizationSummary,
  Permission,
} from "@stores/organization/type";
import { INITIAL_STATE as TEAM_INITIAL_STATE } from "@stores/team/reducer";
import { INITIAL_STATE as USER_INITIAL_STATE } from "@stores/user/reducer";
import type { User } from "@stores/user/type";
import { fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { createStore } from "redux";
import { describe, expect, it } from "vitest";
import "@/i18n";
import organizationActionTypes from "@stores/organization/actionTypes";
import { OrganizationSection } from "./OrganizationSection";

let dispatched: { type: string; payload?: unknown }[] = [];

const renderSection = (
  role: OrganizationSummary["role"],
  permissions: Permission[],
  over: Partial<OrganizationSummary> = {},
) => {
  dispatched = [];
  const organization: OrganizationSummary = {
    id: "acme",
    handle: "acme",
    name: "Acme",
    bio: "We build agents.",
    avatarUrl: null,
    personal: false,
    role,
    permissions,
    memberCount: 2,
    createdAt: "2026-11-01T00:00:00.000Z",
    ...over,
  };
  const state = {
    user: { ...USER_INITIAL_STATE, user: { id: "me", name: "Ada" } as User },
    organization: {
      ...ORGANIZATION_INITIAL_STATE,
      items: [organization],
      activeId: organization.id,
      status: "loaded" as const,
    },
    team: TEAM_INITIAL_STATE,
  };
  const store = createStore((current = state, action) => {
    dispatched.push(action as { type: string });
    return current;
  });
  render(
    <Provider store={store}>
      <MemoryRouter>
        <OrganizationSection />
      </MemoryRouter>
    </Provider>,
  );
};

const updates = () =>
  dispatched.filter(
    (action) =>
      action.type === organizationActionTypes.UPDATE_ORGANIZATION_REQUESTED,
  );

describe("organization details", () => {
  it("lets an owner edit and save the bio", () => {
    renderSection("OWNER", ["org.update", "org.profile"]);

    const bio = screen.getByLabelText("Bio");
    expect(bio).toHaveValue("We build agents.");
    fireEvent.change(bio, { target: { value: "  We price compute.  " } });
    fireEvent.click(screen.getByRole("button", { name: "Update" }));

    expect(updates()).toEqual([
      expect.objectContaining({ payload: { bio: "We price compute." } }),
    ]);
  });

  it("clears the bio when it is emptied", () => {
    renderSection("OWNER", ["org.update", "org.profile"]);

    fireEvent.change(screen.getByLabelText("Bio"), { target: { value: " " } });
    fireEvent.click(screen.getByRole("button", { name: "Update" }));

    expect(updates()).toEqual([
      expect.objectContaining({ payload: { bio: null } }),
    ]);
  });

  it("hides the bio from members who are not owners", () => {
    renderSection("ADMIN", ["org.update"]);

    expect(screen.queryByLabelText("Bio")).toBeNull();
    expect(screen.getByLabelText("Organization name")).toBeInTheDocument();
  });

  it("leaves a personal workspace's bio to the profile", () => {
    renderSection("OWNER", ["org.update", "org.profile"], { personal: true });

    expect(screen.queryByLabelText("Bio")).toBeNull();
  });
});
