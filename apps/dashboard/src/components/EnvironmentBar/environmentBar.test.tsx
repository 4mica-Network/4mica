import environmentActionTypes from "@stores/environment/actionTypes";
import type { Environment } from "@stores/environment/type";
import { INITIAL_STATE as ORGANIZATION_INITIAL_STATE } from "@stores/organization/reducer";
import type { OrganizationSummary } from "@stores/organization/type";
import { fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { createStore } from "redux";
import { describe, expect, it } from "vitest";
import "@/i18n";
import { EnvironmentBar } from "./index";
import { listPathFor } from "./useLeaveDetail";

const ORGANIZATION: OrganizationSummary = {
  id: "acme",
  handle: "acme",
  name: "Acme",
  avatarUrl: null,
  personal: false,
  role: "DEVELOPER",
  permissions: ["resources.read", "resources.write"],
  memberCount: 3,
  createdAt: "2026-11-01T00:00:00.000Z",
};

let dispatched: { type: string; payload?: unknown }[] = [];

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

const renderBar = ({
  environment = "sandbox" as Environment,
  path = "/agents",
  activeId = ORGANIZATION.id as string | null,
} = {}) => {
  dispatched = [];
  const state = {
    organization: {
      ...ORGANIZATION_INITIAL_STATE,
      items: [ORGANIZATION],
      activeId,
      status: "loaded" as const,
    },
    environment: { environment },
  };
  const store = createStore((current = state, action) => {
    dispatched.push(action as { type: string });
    return current;
  });
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <EnvironmentBar />
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
};

describe("environment bar", () => {
  it("marks sandbox as active and says the data is test data", () => {
    renderBar();

    expect(screen.getByTestId("environment-sandbox")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("environment-bar")).toHaveTextContent(
      "test data",
    );
  });

  it("switches to production and leaves a detail page for its list", () => {
    renderBar({ path: "/agents/a_1" });
    fireEvent.click(screen.getByTestId("environment-production"));

    expect(dispatched).toContainEqual({
      type: environmentActionTypes.SWITCH_ENVIRONMENT_REQUESTED,
      payload: { environment: "production" },
    });
    expect(screen.getByTestId("where")).toHaveTextContent("/agents");
  });

  it("badges production", () => {
    renderBar({ environment: "production" });

    expect(screen.getByTestId("environment-bar")).toHaveTextContent(
      "Production",
    );
  });

  it("stays hidden until an organization is active", () => {
    renderBar({ activeId: null });

    expect(screen.queryByTestId("environment-bar")).toBeNull();
  });

  it("only leaves detail pages outside settings", () => {
    expect(listPathFor("/agents/a_1")).toBe("/agents");
    expect(listPathFor("/agents")).toBeNull();
    expect(listPathFor("/settings/team")).toBeNull();
  });
});
