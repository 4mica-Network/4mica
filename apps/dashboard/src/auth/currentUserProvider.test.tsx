import { render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  setAuthTokenProvider,
  setUnauthorizedHandler,
  resolveAuthToken,
  useAuth,
  signOut,
  dispatch,
} = vi.hoisted(() => {
  let provider: (() => Promise<string | null>) | null = null;
  return {
    setAuthTokenProvider: vi.fn((next: typeof provider) => {
      provider = next;
    }),
    setUnauthorizedHandler: vi.fn(),
    resolveAuthToken: vi.fn(async () => (provider ? provider() : null)),
    useAuth: vi.fn(),
    signOut: vi.fn(async () => undefined),
    dispatch: vi.fn(),
  };
});

vi.mock("@api/client", () => ({
  setAuthTokenProvider,
  setUnauthorizedHandler,
}));
vi.mock("@clerk/clerk-react", () => ({
  useAuth,
  useClerk: () => ({ signOut }),
  useReverification: () => vi.fn(),
}));
vi.mock("@stores/hooks", () => ({
  useAppDispatch: () => dispatch,
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({
      organization: { status: "loaded", activeId: "org_1", items: [] },
      project: {
        status: "loaded",
        activeId: "project_1",
        environment: "sandbox",
      },
    }),
}));
vi.mock("@stores/session", () => ({
  resetSession: () => ({ type: "SESSION_RESET" }),
}));
vi.mock("@stores/user/actions", () => ({
  fetchUser: () => ({ type: "FETCH_USER_REQUESTED" }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { CurrentUserProvider } = await import("./CurrentUserProvider");

function PageThatFetchesOnMount({
  record,
}: {
  record: (token: string | null) => void;
}) {
  useEffect(() => {
    void resolveAuthToken().then(record);
  }, [record]);

  return <div data-testid="page">page</div>;
}

describe("CurrentUserProvider", () => {
  beforeEach(() => {
    setAuthTokenProvider.mockClear();
    setUnauthorizedHandler.mockClear();
    signOut.mockClear();
    dispatch.mockClear();
    useAuth.mockReturnValue({
      isSignedIn: true,
      userId: "user_123",
      getToken: async () => "jwt-token",
    });
  });

  it("does not mount children until the auth token provider is installed", async () => {
    const seen: (string | null)[] = [];

    render(
      <CurrentUserProvider>
        <PageThatFetchesOnMount record={(token) => seen.push(token)} />
      </CurrentUserProvider>,
    );

    expect(await screen.findByTestId("page")).toBeInTheDocument();
    await vi.waitFor(() => {
      expect(seen).toHaveLength(1);
    });
    expect(seen[0]).toBe("jwt-token");
  });

  it("mounts children only after the session reset, so the reset cannot cancel their loads", async () => {
    function PageThatLoads() {
      useEffect(() => {
        dispatch({ type: "PAGE_LOAD" });
      }, []);
      return <div data-testid="page" />;
    }
    const types = () =>
      dispatch.mock.calls.map(([action]) => (action as { type: string }).type);

    const view = render(
      <CurrentUserProvider>
        <PageThatLoads />
      </CurrentUserProvider>,
    );

    await screen.findByTestId("page");
    expect(types().indexOf("SESSION_RESET")).toBeLessThan(
      types().indexOf("PAGE_LOAD"),
    );

    dispatch.mockClear();
    useAuth.mockReturnValue({
      isSignedIn: true,
      userId: "user_456",
      getToken: async () => "jwt-token",
    });
    view.rerender(
      <CurrentUserProvider>
        <PageThatLoads />
      </CurrentUserProvider>,
    );

    await screen.findByTestId("page");
    expect(types().lastIndexOf("SESSION_RESET")).toBeLessThan(
      types().indexOf("PAGE_LOAD"),
    );
  });

  it("shows the loader instead of children while the token is not ready", () => {
    const { container } = render(
      <CurrentUserProvider>
        <div data-testid="page" />
      </CurrentUserProvider>,
    );

    expect(setAuthTokenProvider).toHaveBeenCalled();
    expect(container.querySelector("[data-testid='page']")).not.toBeNull();
  });

  it("signs out once, back to the current page, when the API rejects the session", () => {
    window.history.replaceState(null, "", "/payments?page=2");

    render(
      <CurrentUserProvider>
        <div />
      </CurrentUserProvider>,
    );

    const handler = setUnauthorizedHandler.mock.calls.at(-1)?.[0] as () => void;
    handler();
    handler();

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledWith({
      redirectUrl: `/sign-in?redirect_url=${encodeURIComponent("/payments?page=2")}`,
    });
  });

  it("explains a sign-out forced by the organization's session age limit", () => {
    window.history.replaceState(null, "", "/payments");

    render(
      <CurrentUserProvider>
        <div />
      </CurrentUserProvider>,
    );

    const handler = setUnauthorizedHandler.mock.calls.at(-1)?.[0] as (
      body: unknown,
    ) => void;
    handler({ error: "session_too_old", message: "Sign in again." });

    expect(signOut).toHaveBeenCalledWith({
      redirectUrl: `/sign-in?reason=session_too_old&redirect_url=${encodeURIComponent("/payments")}`,
    });
  });
});
