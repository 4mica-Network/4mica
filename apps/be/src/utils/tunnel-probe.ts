export const PROBE_HEADER = "x-4mica-tunnel-probe";
export const PROBE_ANSWER = "x-4mica-tunnel";
const TIMEOUT_MS = 8_000;

export const probeTunnel = async (
  url: string,
  token: string,
  send: typeof fetch = fetch,
): Promise<boolean> => {
  try {
    const response = await send(url, {
      method: "GET",
      headers: { [PROBE_HEADER]: token },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return (
      response.status === 204 && response.headers.get(PROBE_ANSWER) === "ok"
    );
  } catch {
    return false;
  }
};
