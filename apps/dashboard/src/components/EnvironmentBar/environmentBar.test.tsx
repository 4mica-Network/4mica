import environmentActionTypes from "@stores/environment/actionTypes";
import type { Environment } from "@stores/environment/type";
import { fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { createStore } from "redux";
import { describe, expect, it } from "vitest";
import "@/i18n";
import { showsEnvironment } from "@/components/AppShell";
import { EnvironmentBar } from "./index";
import { listPathFor } from "./useLeaveDetail";

let dispatched: { type: string; payload?: unknown }[] = [];

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

const renderBar = ({
  environment = "sandbox" as Environment,
  path = "/agents",
} = {}) => {
  dispatched = [];
  const state = { environment: { environment } };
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

  it("does nothing when the active environment is chosen again", () => {
    renderBar({ path: "/agents/a_1" });
    fireEvent.click(screen.getByTestId("environment-sandbox"));

    expect(
      dispatched.some(
        (action) =>
          action.type === environmentActionTypes.SWITCH_ENVIRONMENT_REQUESTED,
      ),
    ).toBe(false);
    expect(screen.getByTestId("where")).toHaveTextContent("/agents/a_1");
  });

  it("badges production", () => {
    renderBar({ environment: "production" });

    expect(screen.getByTestId("environment-bar")).toHaveTextContent(
      "Production",
    );
  });

  it("only leaves detail pages outside settings", () => {
    expect(listPathFor("/agents/a_1")).toBe("/agents");
    expect(listPathFor("/agents")).toBeNull();
    expect(listPathFor("/settings/team")).toBeNull();
  });

  it("shows on resource pages and developer settings, not account pages", () => {
    expect(showsEnvironment("/agents")).toBe(true);
    expect(showsEnvironment("/")).toBe(true);
    expect(showsEnvironment("/settings/developer")).toBe(true);
    expect(showsEnvironment("/settings/profile")).toBe(false);
    expect(showsEnvironment("/help")).toBe(false);
  });
});
