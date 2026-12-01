import financeActionTypes from "@stores/finance/actionTypes";
import { INITIAL_STATE as FINANCE_INITIAL_STATE } from "@stores/finance/reducer";
import type { SpendingPolicy } from "@stores/finance/type";
import { INITIAL_STATE as ORGANIZATION_INITIAL_STATE } from "@stores/organization/reducer";
import type { OrganizationSummary } from "@stores/organization/type";
import { INITIAL_STATE as PROJECT_INITIAL_STATE } from "@stores/project/reducer";
import { INITIAL_STATE as USER_INITIAL_STATE } from "@stores/user/reducer";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { createStore } from "redux";
import { describe, expect, it } from "vitest";
import "@/i18n";
import { PolicyDetail } from "@/pages/policy-detail";
import { SpendingPolicies } from "./index";

const organization = (
  over: Partial<OrganizationSummary> = {},
): OrganizationSummary => ({
  id: "me",
  handle: "ada",
  name: "Ada",
  avatarUrl: null,
  personal: true,
  role: "OWNER",
  permissions: ["finance.read", "finance.manage"],
  memberCount: 1,
  createdAt: "2026-11-01T00:00:00.000Z",
  ...over,
});

let dispatched: { type: string; payload?: unknown }[] = [];

const POLICY: SpendingPolicy = {
  id: "pol_1",
  name: "Research budget",
  scope: "ORGANIZATION",
  projectId: null,
  agentId: null,
  apiKeyId: null,
  mode: "ENFORCE",
  network: "BASE_SEPOLIA",
  assetAddress: null,
  perPaymentLimit: "5",
  dailyLimit: "100",
  monthlyLimit: null,
  approvalThreshold: null,
  approvalsRequired: 1,
  allowedRecipients: [],
  alertThresholds: [80, 100],
  frozen: false,
  frozenAt: null,
  enabled: true,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  createdBy: null,
  usage: null,
};

const renderPolicies = (
  org: OrganizationSummary,
  {
    path = "/finance/policies",
    policies = [],
    total,
  }: { path?: string; policies?: SpendingPolicy[]; total?: number } = {},
) => {
  const id = path.split("/")[3];
  dispatched = [];
  const state = {
    organization: {
      ...ORGANIZATION_INITIAL_STATE,
      items: [org],
      activeId: org.id,
      status: "loaded" as const,
    },
    project: { ...PROJECT_INITIAL_STATE, organizationId: org.id },
    user: USER_INITIAL_STATE,
    finance: {
      ...FINANCE_INITIAL_STATE,
      policies,
      policiesTotal: total ?? policies.length,
      policiesStatus: "loaded" as const,
      policy: policies.find((policy) => policy.id === id) ?? null,
      policyStatus: (id && !policies.some((policy) => policy.id === id)
        ? "failed"
        : "loaded") as "failed" | "loaded",
    },
  };
  const store = createStore((current = state, action) => {
    dispatched.push(action as { type: string });
    return current;
  });
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/finance/policies" element={<SpendingPolicies />} />
          <Route path="/finance/policies/:id" element={<PolicyDetail />} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
};

const openScopes = async () => {
  const user = userEvent.setup();
  screen.getByLabelText("Applies to").focus();
  await user.keyboard("{ArrowDown}");
  await screen.findByRole("listbox");
};

const startPolicy = (name = "Research budget") => {
  fireEvent.click(screen.getByTestId("policy-create"));
  fireEvent.change(screen.getByLabelText(/Name/), {
    target: { value: name },
  });
};

const next = () => fireEvent.click(screen.getByTestId("policy-form-continue"));

const saved = () =>
  dispatched.filter(
    (action) => action.type === financeActionTypes.SAVE_POLICY_REQUESTED,
  );

describe("spending limits in a personal workspace", () => {
  it("is called Spending limits and leaves alerts to the Alerts page", () => {
    renderPolicies(organization());

    expect(
      screen.getByRole("heading", { name: "Spending limits" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Budget alerts")).toBeNull();
    expect(dispatched).not.toContainEqual(
      expect.objectContaining({
        type: financeActionTypes.FETCH_LIST_REQUESTED,
      }),
    );
  });

  it("creates a limit from its name, its target and its limits only", () => {
    renderPolicies(organization());
    startPolicy();
    next();
    next();

    expect(screen.getByLabelText("Per payment")).toBeInTheDocument();
    expect(screen.getByTestId("policy-alerts-note")).toHaveTextContent("80%");
    expect(screen.queryByLabelText(/Allowed recipients/)).toBeNull();
    expect(screen.queryByLabelText(/Approvals needed/)).toBeNull();
    expect(screen.queryByLabelText(/Alert at/)).toBeNull();
  });

  it("offers all your agents or one agent as a scope", async () => {
    renderPolicies(organization());
    startPolicy();
    next();
    await openScopes();

    await waitFor(() =>
      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual(["All your agents", "Agent"]),
    );
  });
});

describe("spending policies in an organization", () => {
  it("offers every scope", async () => {
    renderPolicies(organization({ id: "acme", personal: false }));

    expect(
      screen.getByRole("heading", { name: "Policies & budgets" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Budget alerts")).toBeNull();
    expect(screen.queryByText(/isn't in the payment path/)).toBeNull();

    startPolicy();
    next();
    await openScopes();
    await waitFor(() =>
      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toContain("Whole organization"),
    );
    expect(screen.getAllByRole("option")).toHaveLength(4);
  });
});

describe("creating a policy step by step", () => {
  it("stays on the first step until the policy has a name", () => {
    renderPolicies(organization());
    fireEvent.click(screen.getByTestId("policy-create"));
    next();

    expect(screen.getByText("Give the policy a name.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Applies to")).toBeNull();
  });

  it("goes back without losing what was entered", () => {
    renderPolicies(organization());
    startPolicy("Daily cap");
    next();
    fireEvent.click(screen.getByTestId("policy-form-back"));

    expect(screen.getByLabelText(/Name/)).toHaveValue("Daily cap");
  });

  it("picks a token and offers no policy without one", () => {
    renderPolicies(organization());
    startPolicy();
    next();
    next();

    expect(screen.getByLabelText(/Token/)).not.toHaveTextContent("Any token");
    expect(screen.getByLabelText("Per payment")).toBeEnabled();
  });

  it("refuses to create a policy without a limit", () => {
    renderPolicies(organization());
    startPolicy();
    next();
    next();
    fireEvent.click(screen.getByTestId("policy-form-submit"));

    expect(screen.getByText("Set at least one limit.")).toBeInTheDocument();
    expect(saved()).toHaveLength(0);
  });

  it("saves the policy from the last step", () => {
    renderPolicies(organization());
    startPolicy("Daily cap");
    next();
    next();
    expect(saved()).toHaveLength(0);

    fireEvent.change(screen.getByLabelText("Daily limit"), {
      target: { value: "25" },
    });
    fireEvent.click(screen.getByTestId("policy-form-submit"));

    expect(saved()).toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({
          data: expect.objectContaining({
            name: "Daily cap",
            scope: "ORGANIZATION",
            dailyLimit: "25",
            network: expect.any(String),
            alertThresholds: [80, 100],
          }),
        }),
      }),
    );
  });
});

describe("the policy list", () => {
  it("pages through policies", () => {
    renderPolicies(organization({ id: "acme", personal: false }), {
      policies: [POLICY],
      total: 45,
    });

    fireEvent.click(screen.getByRole("button", { name: /Next/ }));

    expect(dispatched).toContainEqual({
      type: financeActionTypes.SET_POLICY_PAGE,
      payload: { page: 2 },
    });
  });
});

describe("a policy's page", () => {
  const team = organization({ id: "acme", personal: false });

  it("lists policies as connected rows that open their page", () => {
    renderPolicies(team, { policies: [POLICY] });

    expect(screen.getByTestId("policies-list")).toContainElement(
      screen.getByTestId("policy-pol_1"),
    );
    expect(screen.getByTestId("policy-link-pol_1")).toHaveAttribute(
      "href",
      "/finance/policies/pol_1",
    );
    expect(screen.queryByTestId("policy-limits-pol_1")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByTestId("policy-freeze")).toBeNull();
    expect(screen.queryByTestId("policy-delete")).toBeNull();
  });

  it("shows each limit's usage on its own card", () => {
    renderPolicies(team, {
      path: "/finance/policies/pol_1",
      policies: [
        {
          ...POLICY,
          monthlyLimit: "3000",
          usage: {
            asset: null,
            spentToday: "25",
            spentThisMonth: "300",
            reserved: "0",
          },
        },
      ],
    });

    expect(screen.getByTestId("policy-usage-daily-pol_1")).toHaveTextContent(
      "25%",
    );
    expect(screen.getByTestId("policy-usage-monthly-pol_1")).toHaveTextContent(
      "10%",
    );
  });

  it("asks before freezing or deleting a policy", () => {
    renderPolicies(team, {
      path: "/finance/policies/pol_1",
      policies: [POLICY],
    });
    const requested = (type: string) =>
      dispatched.filter((action) => action.type === type);

    fireEvent.click(screen.getByTestId("policy-freeze"));
    expect(requested(financeActionTypes.FREEZE_POLICY_REQUESTED)).toHaveLength(
      0,
    );
    fireEvent.click(screen.getByTestId("policy-freeze-dialog-confirm"));
    expect(requested(financeActionTypes.FREEZE_POLICY_REQUESTED)).toEqual([
      expect.objectContaining({ payload: { id: "pol_1", frozen: true } }),
    ]);

    fireEvent.click(screen.getByTestId("policy-delete"));
    expect(requested(financeActionTypes.DELETE_POLICY_REQUESTED)).toHaveLength(
      0,
    );
    fireEvent.click(screen.getByTestId("policy-delete-dialog-confirm"));
    expect(requested(financeActionTypes.DELETE_POLICY_REQUESTED)).toEqual([
      expect.objectContaining({ payload: { id: "pol_1" } }),
    ]);
  });

  it("offers the advanced setup", () => {
    renderPolicies(team, {
      path: "/finance/policies/pol_1",
      policies: [POLICY],
    });

    expect(
      screen.getByRole("heading", { name: "Research budget" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Approvals needed/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Allowed recipients/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Alert at/)).toHaveValue("80, 100");
  });

  it("saves only the section that changed, keeping the rest", () => {
    renderPolicies(team, {
      path: "/finance/policies/pol_1",
      policies: [POLICY],
    });

    fireEvent.change(screen.getByLabelText(/Alert at/), {
      target: { value: "50, 90" },
    });
    fireEvent.change(screen.getByLabelText("Per payment"), {
      target: { value: "9" },
    });
    fireEvent.submit(
      screen.getByTestId("policy-advanced").closest("form") as HTMLFormElement,
    );

    expect(saved()).toEqual([
      expect.objectContaining({
        payload: {
          id: "pol_1",
          data: expect.objectContaining({
            alertThresholds: [50, 90],
            perPaymentLimit: "5",
            dailyLimit: "100",
          }),
        },
      }),
    ]);
  });

  it("names a personal policy after your agents and hides approvals", () => {
    renderPolicies(organization(), {
      path: "/finance/policies/pol_1",
      policies: [POLICY],
    });

    expect(screen.getAllByText(/All your agents/).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText(/Approvals needed/)).toBeNull();
    expect(screen.getByLabelText(/Allowed recipients/)).toBeInTheDocument();
  });

  it("says when the policy is gone", () => {
    renderPolicies(team, { path: "/finance/policies/nope" });

    expect(
      screen.getByText("That policy no longer exists."),
    ).toBeInTheDocument();
  });
});
