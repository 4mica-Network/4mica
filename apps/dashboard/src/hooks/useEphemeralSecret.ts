import { useAuth } from "@clerk/clerk-react";
import type { RevealedSecret } from "@stores/developer/type";
import { useCallback, useEffect, useState } from "react";

export const EPHEMERAL_SECRET_TTL_MS = 60_000;

interface Held<T> {
  secret: T;
  shown: boolean;
}

export function useEphemeralSecret<T = RevealedSecret>(
  ttlMs = EPHEMERAL_SECRET_TTL_MS,
) {
  const { isSignedIn } = useAuth();
  const [held, setHeld] = useState<Held<T> | null>(null);

  const clear = useCallback(() => setHeld(null), []);
  const reveal = useCallback(
    (secret: T) => setHeld({ secret, shown: !document.hidden }),
    [],
  );

  useEffect(() => {
    if (!held) {
      return;
    }
    if (!held.shown) {
      const onVisibilityChange = () => {
        if (!document.hidden) {
          setHeld((current) => current && { ...current, shown: true });
        }
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
      return () =>
        document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    const onVisibilityChange = () => {
      if (document.hidden) {
        clear();
      }
    };
    const timer = setTimeout(clear, ttlMs);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [held, ttlMs, clear]);

  useEffect(() => {
    if (!isSignedIn) {
      clear();
    }
  }, [isSignedIn, clear]);

  return {
    secret: isSignedIn && held?.shown ? held.secret : null,
    reveal,
    clear,
  };
}
