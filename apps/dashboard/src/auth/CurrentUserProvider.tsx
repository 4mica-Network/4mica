import { setAuthTokenProvider, setUnauthorizedHandler } from "@api/client";
import { useAuth, useClerk } from "@clerk/clerk-react";
import { fetchConfig } from "@stores/config/actions";
import { selectEnvironment } from "@stores/environment/selector";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { fetchOrganizations } from "@stores/organization/actions";
import {
  selectActiveOrganizationId,
  selectHasResolvedOrganizations,
} from "@stores/organization/selector";
import { resetSession } from "@stores/session";
import { fetchUser } from "@stores/user/actions";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { signInPath } from "@/auth/accessHandling";
import { FullScreenLoader } from "@/auth/FullScreenLoader";
import { useSecurityBridges } from "@/auth/useSecurityBridges";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { accessErrorFromBody } from "@/lib/accessErrors";
import { clearVerifyToken } from "@/lib/verifyToken";

export function CurrentUserProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { isSignedIn, userId, getToken } = useAuth();
  const { signOut } = useClerk();
  const dispatch = useAppDispatch();
  const [tokenReady, setTokenReady] = useState(false);
  const [sessionUserId, setSessionUserId] = useState<string | null>(null);
  const organizationsResolved = useAppSelector(selectHasResolvedOrganizations);
  const activeOrganizationId = useAppSelector(selectActiveOrganizationId);
  const environment = useAppSelector(selectEnvironment);

  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  const signOutRef = useRef(signOut);
  signOutRef.current = signOut;

  const signingOut = useRef(false);
  const signOutTo = useRef((redirectUrl: string) => {
    if (signingOut.current) {
      return;
    }
    signingOut.current = true;
    void signOutRef.current({ redirectUrl });
  }).current;

  const reauth = useSecurityBridges(signOutTo);

  useEffect(() => {
    setAuthTokenProvider((options) =>
      getTokenRef.current(
        options?.forceRefresh ? { skipCache: true } : undefined,
      ),
    );
    setUnauthorizedHandler((body) => {
      const tooOld = accessErrorFromBody(body)?.code === "session_too_old";
      signOutTo(signInPath({ reason: tooOld ? "session_too_old" : null }));
    });
    setTokenReady(true);
    return () => {
      setAuthTokenProvider(null);
      setUnauthorizedHandler(null);
    };
  }, [signOutTo]);

  useEffect(() => {
    if (!tokenReady || !isSignedIn || !userId) {
      return;
    }
    dispatch(resetSession());
    dispatch(fetchOrganizations());
    dispatch(fetchUser());
    setSessionUserId(userId);
    return () => {
      dispatch(resetSession());
      clearVerifyToken();
      setSessionUserId(null);
    };
  }, [dispatch, isSignedIn, tokenReady, userId]);

  useEffect(() => {
    if (!tokenReady || !isSignedIn) {
      return;
    }
    dispatch(fetchConfig());
    const revalidate = () => {
      if (document.visibilityState === "visible") {
        dispatch(fetchConfig());
      }
    };
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      document.removeEventListener("visibilitychange", revalidate);
    };
  }, [dispatch, isSignedIn, tokenReady]);

  if (
    !tokenReady ||
    (isSignedIn && sessionUserId !== userId) ||
    !organizationsResolved
  ) {
    return <FullScreenLoader />;
  }

  return (
    <>
      <Fragment key={`${activeOrganizationId ?? "default"}:${environment}`}>
        {children}
      </Fragment>
      <ConfirmDialog
        isOpen={reauth.signInPrompt}
        title={t("auth.reauth.title")}
        confirmLabel={t("auth.reauth.confirm")}
        intent="invert"
        onConfirm={reauth.signInAgain}
        onClose={reauth.closeSignInPrompt}
        data-testid="reauth-sign-in"
      >
        <p>{t("auth.reauth.body")}</p>
      </ConfirmDialog>
    </>
  );
}
