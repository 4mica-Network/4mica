export const SESSION_RESET = "SESSION_RESET";

const SHARED = ["config"] as const;

export const resetSession = (kept: readonly string[] = SHARED) => ({
  type: SESSION_RESET,
  kept,
});

type Reducer<S> = (state: S | undefined, action: { type: string }) => S;

const keep = <S>(state: S, kept: readonly string[]): S =>
  Object.fromEntries(
    Object.entries(state as Record<string, unknown>).filter(([name]) =>
      kept.includes(name),
    ),
  ) as S;

export const withSessionReset =
  <S extends { config: unknown }>(reducer: Reducer<S>): Reducer<S> =>
  (state, action) =>
    action.type === SESSION_RESET
      ? reducer(
          state
            ? keep(
                state,
                (action as { kept?: readonly string[] }).kept ?? SHARED,
              )
            : undefined,
          action,
        )
      : reducer(state, action);
