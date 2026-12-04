import { requestEnvironment, setRequestEnvironment } from "@api/environment";
import { SESSION_RESET } from "@stores/session";
import { runSaga } from "redux-saga";
import { beforeEach, describe, expect, it } from "vitest";
import { environmentSet, switchEnvironment } from "./actions";
import actionTypes from "./actionTypes";
import { ENVIRONMENT_STORAGE_KEY, readEnvironment } from "./persist";
import reducer from "./reducer";
import { KEPT_ON_ENVIRONMENT_SWITCH, switchEnvironment as saga } from "./saga";
import type { Environment } from "./type";

const run = async (from: Environment, to: Environment) => {
  const dispatched: { type: string; payload?: unknown; kept?: unknown }[] = [];
  await runSaga(
    {
      dispatch: (action: { type: string }) => dispatched.push(action),
      getState: () => ({ environment: { environment: from } }),
    },
    saga,
    switchEnvironment(to),
  ).toPromise();
  return dispatched;
};

describe("environment", () => {
  beforeEach(() => {
    localStorage.clear();
    setRequestEnvironment("production");
  });

  it("starts in production so existing accounts see their data", () => {
    expect(readEnvironment()).toBe("production");
    expect(reducer(undefined, { type: "@@INIT" })).toEqual({
      environment: "production",
    });
  });

  it("comes back to the environment chosen last", () => {
    localStorage.setItem(ENVIRONMENT_STORAGE_KEY, "sandbox");

    expect(reducer(undefined, { type: "@@INIT" })).toEqual({
      environment: "sandbox",
    });
  });

  it("ignores anything stored that is not an environment", () => {
    localStorage.setItem(ENVIRONMENT_STORAGE_KEY, "staging");

    expect(readEnvironment()).toBe("production");
  });

  it("switches requests, storage and state, then drops the old data", async () => {
    const dispatched = await run("production", "sandbox");

    expect(requestEnvironment()).toBe("sandbox");
    expect(localStorage.getItem(ENVIRONMENT_STORAGE_KEY)).toBe("sandbox");
    expect(dispatched).toEqual([
      environmentSet("sandbox"),
      { type: SESSION_RESET, kept: KEPT_ON_ENVIRONMENT_SWITCH },
    ]);
  });

  it("keeps the account, never the resources", () => {
    expect(KEPT_ON_ENVIRONMENT_SWITCH).toEqual(
      expect.arrayContaining(["user", "config", "environment"]),
    );
    for (const slice of ["agent", "apiListing", "payment", "wallet"]) {
      expect(KEPT_ON_ENVIRONMENT_SWITCH).not.toContain(slice);
    }
  });

  it("does nothing when asked for the environment already in use", async () => {
    expect(await run("sandbox", "sandbox")).toEqual([]);
    expect(localStorage.getItem(ENVIRONMENT_STORAGE_KEY)).toBeNull();
  });

  it("only changes on the set action", () => {
    const state = { environment: "production" as const };

    expect(reducer(state, switchEnvironment("sandbox"))).toBe(state);
    expect(
      reducer(state, { type: actionTypes.ENVIRONMENT_SET, payload: {} }),
    ).toBe(state);
  });
});
