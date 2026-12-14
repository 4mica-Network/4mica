import { INITIAL_STATE as FINANCE_INITIAL_STATE } from "@stores/finance/reducer";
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
import { GovernanceSettings } from "./index";

const SETTINGS = {
  financeRecipientIds: [],
  auditRetentionDays: null,
};

let dispatched: { type: string; payload?: unknown }[] = [];

const renderGovernance = (
  role: OrganizationSummary["role"],
  permissions: Permission[],
) => {
  dispatched = [];
  const organization: OrganizationSummary = {
    id: "acme",
    handle: "acme",
    name: "Acme",
    avatarUrl: null,
    personal: false,
    role,
    permissions,
    memberCount: 2,
    createdAt: "2026-11-01T00:00:00.000Z",
  };
  const state = {
    user: { ...USER_INITIAL_STATE, user: { id: "me", name: "Ada" } as User },
    organization: {
      ...ORGANIZATION_INITIAL_STATE,
      items: [organization],
      activeId: organization.id,
      status: "loaded" as const,
    },
    team: { ...TEAM_INITIAL_STATE, membersStatus: "loaded" as const },
    finance: {
      ...FINANCE_INITIAL_STATE,
      governance: SETTINGS,
      governanceStatus: "loaded" as const,
    },
  };
  const store = createStore((current = state, action) => {
    dispatched.push(action as { type: string });
    return current;
  });
  render(
    <Provider store={store}>
      <MemoryRouter>
        <GovernanceSettings />
      </MemoryRouter>
    </Provider>,
  );
};

describe("governance settings", () => {
  it("explains who is emailed when no recipient is chosen", () => {
    renderGovernance("OWNER", ["finance.read", "governance.manage"]);

    expect(
      screen.getByTestId("governance-recipients-empty-empty-state"),
    ).toHaveTextContent("Everyone who manages finance");
    expect(screen.getByTestId("governance-recipients-add")).toBeInTheDocument();
  });

  it("lets an owner change and save the rules", () => {
    renderGovernance("OWNER", ["finance.read", "governance.manage"]);

    expect(screen.queryByTestId("governance-read-only")).toBeNull();
    fireEvent.change(screen.getByLabelText("Keep entries for (days)"), {
      target: { value: "90" },
    });
    fireEvent.click(screen.getByTestId("governance-save"));

    expect(dispatched).toContainEqual({
      type: "SAVE_GOVERNANCE_REQUESTED",
      payload: { financeRecipientIds: [], auditRetentionDays: 90 },
      meta: { pendingKey: "governance" },
    });
  });

  it("refuses a retention outside 30 to 3650 days", () => {
    renderGovernance("OWNER", ["finance.read", "governance.manage"]);

    fireEvent.change(screen.getByLabelText("Keep entries for (days)"), {
      target: { value: "5" },
    });

    expect(screen.getByTestId("governance-save")).toBeDisabled();
  });

  it("shows the rules without edit controls to anyone who can only read finance", () => {
    renderGovernance("FINANCE", ["finance.read", "finance.manage"]);

    expect(screen.queryByTestId("governance-read-only")).toBeNull();
    expect(screen.queryByTestId("governance-save")).toBeNull();
    expect(screen.queryByTestId("governance-recipients-add")).toBeNull();
    expect(screen.getByLabelText("Keep entries for (days)")).toBeDisabled();
  });

  it("shows nothing without finance.read", () => {
    renderGovernance("VIEWER", ["resources.read"]);
    expect(screen.queryByLabelText("Keep entries for (days)")).toBeNull();
    expect(screen.queryByTestId("governance-recipients-add")).toBeNull();
  });
});
