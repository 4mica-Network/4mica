import { INITIAL_STATE as ORGANIZATION_INITIAL_STATE } from "@stores/organization/reducer";
import { SESSION_RESET } from "@stores/session";
import { runSaga } from "redux-saga";
import { beforeEach, describe, expect, it } from "vitest";
import { environmentSet, switchEnvironment } from "./actions";
import { ENVIRONMENT_STORAGE_KEY } from "./persist";
import reducer from "./reducer";
import { switchEnvironment as switchSaga } from "./saga";
import { scopeHeaders } from "./selector";

const root = (environment: "sandbox" | "production", activeId: string | null) =>
  ({
    organization: { ...ORGANIZATION_INITIAL_STATE, activeId },
    environment: { environment },
  }) as never;

const record = async (
  state: unknown,
  action: ReturnType<typeof switchEnvironment>,
) => {
  const dispatched: { type: string; meta?: { keep?: string[] } }[] = [];
  await runSaga(
    {
      dispatch: (item: { type: string }) => dispatched.push(item),
      getState: () => state,
    },
    switchSaga,
    action,
  ).toPromise();
  return dispatched;
};

describe("environment store", () => {
  beforeEach(() => localStorage.clear());

  it("sets the environment", () => {
    expect(
      reducer({ environment: "sandbox" }, environmentSet("production")),
    ).toEqual({ environment: "production" });
  });

  it("sends the organization and environment with every request", () => {
    expect(scopeHeaders(root("production", "acme"))).toEqual({
      "X-Org-Id": "acme",
      "X-Environment": "production",
    });
    expect(scopeHeaders(root("sandbox", null))).toBeNull();
  });

  it("remembers the switch and resets the session but keeps the environment", async () => {
    const dispatched = await record(
      root("sandbox", "acme"),
      switchEnvironment("production"),
    );

    expect(dispatched[0]).toEqual(environmentSet("production"));
    expect(dispatched[1]).toMatchObject({
      type: SESSION_RESET,
      meta: { keep: ["user", "organization", "environment"] },
    });
    expect(localStorage.getItem(ENVIRONMENT_STORAGE_KEY)).toBe("production");
  });

  it("does nothing when the environment is already active", async () => {
    expect(
      await record(root("sandbox", "acme"), switchEnvironment("sandbox")),
    ).toEqual([]);
  });
});
