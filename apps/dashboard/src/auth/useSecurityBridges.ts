import { useClerk, useReverification, useUser } from "@clerk/clerk-react";
import { isReverificationCancelledError } from "@clerk/clerk-react/errors";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import { switchOrganization } from "@stores/organization/actions";
import {
  selectActiveOrganization,
  selectPersonalOrganization,
} from "@stores/organization/selector";
import { useEffect, useRef, useState } from "react";
import { setAccessErrorHandler } from "@/lib/accessErrors";
import { setReverifier } from "@/lib/reauth";
import { handleAccessError, signInPath } from "./accessHandling";

type ReverificationLevel = "first_factor" | "multi_factor";

export const reverificationHint = (level: ReverificationLevel) =>
  ({
    clerk_error: {
      type: "forbidden",
      reason: "reverification-error",
      metadata: { reverification: { level, afterMinutes: 10 } },
    },
  }) as const;

interface ReverifiableUser {
  passwordEnabled: boolean;
  passkeys: readonly unknown[];
  twoFactorEnabled: boolean;
}

export const reverificationLevel = (
  user: ReverifiableUser | null | undefined,
): ReverificationLevel | null => {
  if (!user || (!user.passwordEnabled && user.passkeys.length === 0)) {
    return null;
  }
  return user.twoFactorEnabled ? "multi_factor" : "first_factor";
};

interface Attempt {
  asked: boolean;
  level: ReverificationLevel;
}

const askOnce = async (attempt: Attempt) => {
  if (attempt.asked) {
    return true;
  }
  attempt.asked = true;
  return reverificationHint(attempt.level);
};

export function useSecurityBridges(signOutTo: (path: string) => void) {
  const dispatch = useAppDispatch();
  const clerk = useClerk();
  const { user } = useUser();
  const [signInPrompt, setSignInPrompt] = useState(false);
  const level = useRef(reverificationLevel(user));
  level.current = reverificationLevel(user);
  const reverify = useReverification(askOnce);
  const personal = useAppSelector(selectPersonalOrganization);
  const active = useAppSelector(selectActiveOrganization);

  const latest = useRef({ signOutTo, clerk, personal, active, dispatch });
  latest.current = { signOutTo, clerk, personal, active, dispatch };

  useEffect(() => {
    setReverifier(async () => {
      const current = level.current;
      if (!current) {
        setSignInPrompt(true);
        return false;
      }
      try {
        return (await reverify({ asked: false, level: current })) === true;
      } catch (error) {
        if (isReverificationCancelledError(error)) {
          return false;
        }
        throw error;
      }
    });
    return () => setReverifier(null);
  }, [reverify]);

  useEffect(() => {
    setAccessErrorHandler((access) =>
      handleAccessError(access, {
        signOutTo: (path) => latest.current.signOutTo(path),
        openUserProfile: () => latest.current.clerk.openUserProfile(),
        personalOrganizationId: () => latest.current.personal?.id ?? null,
        activeOrganizationIsPersonal: () =>
          Boolean(latest.current.active?.personal),
        switchOrganization: (id) =>
          latest.current.dispatch(switchOrganization(id)),
      }),
    );
    return () => setAccessErrorHandler(null);
  }, []);

  return {
    signInPrompt,
    closeSignInPrompt: () => setSignInPrompt(false),
    signInAgain: () =>
      latest.current.signOutTo(signInPath({ reason: "reauth" })),
  };
}
