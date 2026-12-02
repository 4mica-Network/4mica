import { INITIAL_STATE as ORGANIZATION_INITIAL_STATE } from "@stores/organization/reducer";
import type {
  OrganizationSummary,
  Permission,
} from "@stores/organization/type";
import { INITIAL_STATE as TEAM_INITIAL_STATE } from "@stores/team/reducer";
import type { Member } from "@stores/team/type";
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
  members: Member[] = [],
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
    team: { ...TEAM_INITIAL_STATE, members },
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

const member = (userId: string, role: Member["role"]): Member => ({
  userId,
  name: userId,
  username: null,
  email: null,
  avatarUrl: null,
  role,
  joinedAt: "2026-11-01T00:00:00.000Z",
});

describe("leaving the organization", () => {
  it("keeps the only owner from leaving while others remain", () => {
    renderSection("OWNER", ["org.update"], { memberCount: 2 }, [
      member("me", "OWNER"),
      member("grace", "ADMIN"),
    ]);

    expect(screen.getByTestId("organization-leave")).toBeDisabled();
    expect(
      screen.getByText(
        "You're the only owner. Make someone else an owner before you leave.",
      ),
    ).toBeInTheDocument();
  });

  it("lets an owner leave when another owner remains", () => {
    renderSection("OWNER", ["org.update"], { memberCount: 2 }, [
      member("me", "OWNER"),
      member("grace", "OWNER"),
    ]);

    expect(screen.getByTestId("organization-leave")).toBeEnabled();
  });

  it("lets any other member leave", () => {
    renderSection("DEVELOPER", [], { memberCount: 2 }, [
      member("ada", "OWNER"),
      member("me", "DEVELOPER"),
    ]);

    expect(screen.getByTestId("organization-leave")).toBeEnabled();
  });

  it("warns the only member that leaving deletes the organization", () => {
    renderSection("OWNER", ["org.update"], { memberCount: 1 }, [
      member("me", "OWNER"),
    ]);

    expect(screen.getByTestId("organization-leave")).toBeEnabled();
    expect(
      screen.getByText("You're the only member, so leaving deletes Acme."),
    ).toBeInTheDocument();
  });
});
