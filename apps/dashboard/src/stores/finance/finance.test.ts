import { HttpError } from "@4mica/http";
import { runSaga } from "redux-saga";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FinanceState } from "./type";

const api = vi.hoisted(() => ({
  getSpendingPolicies: vi.fn(),
  getSpendingPolicy: vi.fn(),
  createSpendingPolicy: vi.fn(),
  updateSpendingPolicy: vi.fn(),
  deleteSpendingPolicy: vi.fn(),
  getAlerts: vi.fn(),
  acknowledgeAlert: vi.fn(),
  getGovernance: vi.fn(),
  updateGovernance: vi.fn(),
}));
vi.mock("@api/finance", () => api);

const { notifyError, notifySuccess } = vi.hoisted(() => ({
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
}));
vi.mock("@/lib/notify", () => ({ notifyError, notifySuccess }));

const saga = await import("./saga");
const actions = await import("./actions");
const actionTypes = (await import("./actionTypes")).default;
const reducerModule = await import("./reducer");
const reducer = reducerModule.default;
const { INITIAL_STATE } = reducerModule;
const badgeTypes = (await import("@stores/financeBadge/actionTypes")).default;

interface Dispatched {
  type: string;
  payload?: unknown;
  meta?: unknown;
}

const record = async (
  worker: (action: never) => Generator,
  action: unknown,
  state: unknown = { finance: INITIAL_STATE },
) => {
  const dispatched: Dispatched[] = [];
  await runSaga(
    {
      dispatch: (next: Dispatched) => dispatched.push(next),
      getState: () => state,
    },
    worker as (a: unknown) => Generator,
    action,
  ).toPromise();
  return dispatched;
};

const types = (dispatched: Dispatched[]) => dispatched.map((a) => a.type);

const POLICY = {
  id: "pol_1",
  name: "Research",
  scope: "ORGANIZATION",
  projectId: null,
  agentId: null,
  apiKeyId: null,
  network: "BASE_SEPOLIA",
  assetAddress: null,
  dailyLimit: "10",
  monthlyLimit: null,
  alertThresholds: [80],
  enabled: true,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  createdBy: null,
  usage: null,
} as const;

beforeEach(() => {
  for (const fn of Object.values(api)) {
    fn.mockReset();
  }
  notifyError.mockReset();
  notifySuccess.mockReset();
});

describe("spending policy sagas", () => {
  it("loads the current page of policies", async () => {
    api.getSpendingPolicies.mockResolvedValue({
      items: [POLICY],
      total: 41,
      page: 3,
      limit: 20,
    });
    const dispatched = await record(
      saga.fetchPolicies,
      actions.fetchPolicies(),
      { finance: { ...INITIAL_STATE, policiesPage: 3 } },
    );
    expect(api.getSpendingPolicies).toHaveBeenCalledWith({
      page: 3,
      limit: 20,
    });
    expect(types(dispatched)).toEqual([
      actionTypes.FETCH_POLICIES_PENDING,
      actionTypes.FETCH_POLICIES_SUCCEEDED,
    ]);

    const state = reducer(INITIAL_STATE, dispatched[1] as never);
    expect(state).toMatchObject({ policiesTotal: 41, policiesPage: 3 });
  });

  it("steps back a page when the one it asked for is now empty", async () => {
    api.getSpendingPolicies.mockResolvedValue({
      items: [],
      total: 20,
      page: 2,
      limit: 20,
    });
    const dispatched = await record(
      saga.fetchPolicies,
      actions.fetchPolicies(),
      { finance: { ...INITIAL_STATE, policiesPage: 2 } },
    );
    expect(dispatched).toContainEqual(actions.setPolicyPage(1));
    expect(types(dispatched)).not.toContain(
      actionTypes.FETCH_POLICIES_SUCCEEDED,
    );
  });

  it("loads one policy, and tells a missing one from a failure", async () => {
    api.getSpendingPolicy.mockResolvedValueOnce(POLICY);
    const loaded = await record(saga.fetchPolicy, actions.fetchPolicy("pol_1"));
    expect(reducer(INITIAL_STATE, loaded[1] as never)).toMatchObject({
      policy: POLICY,
      policyStatus: "loaded",
    });

    api.getSpendingPolicy.mockRejectedValueOnce(
      new HttpError(404, "Not Found", null),
    );
    const missing = await record(
      saga.fetchPolicy,
      actions.fetchPolicy("pol_2"),
    );
    expect(missing[1]?.payload).toMatchObject({
      id: "pol_2",
      notFound: true,
    });

    api.getSpendingPolicy.mockRejectedValueOnce(
      new HttpError(500, "Server Error", null),
    );
    const broken = await record(saga.fetchPolicy, actions.fetchPolicy("pol_3"));
    expect(broken[1]?.payload).toMatchObject({ notFound: false });
  });

  it("creates a new policy and updates an existing one", async () => {
    api.createSpendingPolicy.mockResolvedValue(POLICY);
    api.updateSpendingPolicy.mockResolvedValue(POLICY);
    const data = { name: "Research" } as never;

    await record(saga.savePolicy, actions.savePolicy({ data }));
    await record(saga.savePolicy, actions.savePolicy({ id: "pol_1", data }));

    expect(api.createSpendingPolicy).toHaveBeenCalledWith(data);
    expect(api.updateSpendingPolicy).toHaveBeenCalledWith("pol_1", data);
  });

  it("keeps the form open with the server's field issues", async () => {
    api.createSpendingPolicy.mockRejectedValue(
      new HttpError(400, "Bad Request", {
        error: "validation_failed",
        issues: [{ path: "dailyLimit", message: "Too large" }],
      }),
    );

    const dispatched = await record(
      saga.savePolicy,
      actions.savePolicy({ data: { name: "Research" } as never }),
    );

    const failed = dispatched.find(
      (a) => a.type === actionTypes.FINANCE_ACTION_FAILED,
    );
    expect(failed?.payload).toMatchObject({
      issues: { dailyLimit: "Too large" },
    });
    expect(notifyError).not.toHaveBeenCalled();
    expect(notifySuccess).not.toHaveBeenCalled();
  });

  it("drops a deleted policy", () => {
    const state = reducer(
      { ...INITIAL_STATE, policies: [POLICY as never] },
      actions.deletePolicySucceeded("pol_1", { pendingKey: "policy:pol_1" }),
    );
    expect(state.policies).toEqual([]);
  });
});

describe("alert sagas", () => {
  it("asks for open alerts by default", async () => {
    api.getAlerts.mockResolvedValue({ items: [], nextCursor: null });
    await record(saga.fetchAlerts, actions.fetchAlerts());
    expect(api.getAlerts).toHaveBeenCalledWith({
      limit: saga.FINANCE_PAGE_SIZE,
      acknowledged: "false",
    });
  });

  it("appends the next page after the cursor", async () => {
    const alert = (id: string) => ({ id }) as never;
    api.getAlerts.mockResolvedValue({ items: [alert("b")], nextCursor: null });
    const state: { finance: FinanceState } = {
      finance: {
        ...INITIAL_STATE,
        alerts: {
          ...INITIAL_STATE.alerts,
          items: [alert("a")],
          nextCursor: "cur_1",
          status: "loaded",
          filters: { acknowledged: "" },
        },
      },
    };

    const dispatched = await record(
      saga.fetchAlerts,
      actions.fetchAlerts({ append: true }),
      state,
    );

    expect(api.getAlerts).toHaveBeenCalledWith({
      limit: saga.FINANCE_PAGE_SIZE,
      cursor: "cur_1",
    });
    const next = dispatched.reduce<FinanceState>(
      (current, action) => reducer(current, action as never),
      state.finance,
    );
    expect(next.alerts.items.map((item) => item.id)).toEqual(["a", "b"]);
    expect(next.alerts.nextCursor).toBeNull();
  });

  it("acknowledges an alert and refreshes the badge", async () => {
    const alert = {
      id: "al_1",
      kind: "BUDGET_THRESHOLD",
      title: "80% of budget",
      detail: null,
      policyId: "pol_1",
      projectId: null,
      createdAt: "2026-11-27T00:00:00.000Z",
      acknowledgedAt: "2026-11-27T01:00:00.000Z",
      acknowledgedBy: { id: "u_1", name: "Ada" },
    };
    api.acknowledgeAlert.mockResolvedValue(alert);
    const dispatched = await record(
      saga.acknowledgeAlert,
      actions.acknowledgeAlert({ id: "al_1" }),
    );
    expect(types(dispatched)).toEqual([
      actionTypes.ALERT_UPDATED,
      badgeTypes.FETCH_FINANCE_BADGES_REQUESTED,
    ]);
    const state = reducer(
      {
        ...INITIAL_STATE,
        alerts: {
          ...INITIAL_STATE.alerts,
          items: [{ ...alert, acknowledgedAt: null, acknowledgedBy: null }],
        },
      },
      dispatched[0] as never,
    );
    expect(state.alerts.items[0].acknowledgedAt).not.toBeNull();
  });
});
