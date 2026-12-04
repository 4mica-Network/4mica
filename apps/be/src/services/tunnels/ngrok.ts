import {
  type ProvisionedTunnel,
  type TunnelProvider,
  TunnelProviderError,
} from "./provider";

const API = "https://api.ngrok.com";
const TIMEOUT_MS = 10_000;
const MAX_PAGES = 20;
const NOT_REMOTELY_STOPPABLE = "ERR_NGROK_805";

const failureOf = async (
  response: Response,
): Promise<{ code: string | null; msg: string | null }> => {
  try {
    const text = Array.from(await response.text(), (char) =>
      char < " " ? " " : char,
    ).join("");
    const body = JSON.parse(text) as { error_code?: unknown; msg?: unknown };
    return {
      code: typeof body.error_code === "string" ? body.error_code : null,
      msg:
        typeof body.msg === "string"
          ? body.msg
              .trim()
              .split(/\s{2,}/)[0]
              .slice(0, 200)
          : null,
    };
  } catch {
    return { code: null, msg: null };
  }
};

interface TunnelSessionPage {
  tunnel_sessions?: { id: string; credential?: { id?: string } | null }[];
  next_page_uri?: string | null;
}

export const ngrokProvider = (
  apiKey: string,
  send: typeof fetch = fetch,
): TunnelProvider => {
  const call = async <T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T | null> => {
    const response = await send(path.startsWith("http") ? path : API + path, {
      method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        "ngrok-version": "2",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (response.status === 404 && method !== "POST") {
      return null;
    }
    if (!response.ok) {
      const { code, msg } = await failureOf(response);
      throw new TunnelProviderError(
        `ngrok answered ${response.status}${code ? ` ${code}` : ""} to ${method} ${new URL(path, API).pathname}${msg ? `: ${msg}` : ""}`,
        response.status,
        code,
      );
    }
    return response.status === 204 ? null : ((await response.json()) as T);
  };

  const releaseDomain = async (domainId: string) => {
    await call("DELETE", `/reserved_domains/${encodeURIComponent(domainId)}`);
  };

  return {
    async provision(domain, description): Promise<ProvisionedTunnel> {
      const reserved = await call<{ id: string; domain: string }>(
        "POST",
        "/reserved_domains",
        { domain, description },
      );
      if (!reserved) {
        throw new TunnelProviderError("ngrok reserved no domain");
      }

      try {
        const credential = await call<{ id: string; token: string }>(
          "POST",
          "/credentials",
          { description, acl: [`bind:${reserved.domain}`] },
        );
        if (!credential?.token) {
          throw new TunnelProviderError("ngrok returned no authtoken");
        }
        return {
          domain: reserved.domain,
          domainId: reserved.id,
          credentialId: credential.id,
          authtoken: credential.token,
        };
      } catch (error) {
        await releaseDomain(reserved.id).catch(() => {});
        throw error;
      }
    },

    async stopSessions(credentialId) {
      let next: string | null = "/tunnel_sessions?limit=100";
      for (let page = 0; next && page < MAX_PAGES; page += 1) {
        const listed: TunnelSessionPage | null = await call<TunnelSessionPage>(
          "GET",
          next,
        );
        for (const session of listed?.tunnel_sessions ?? []) {
          if (session.credential?.id === credentialId) {
            await call(
              "POST",
              `/tunnel_sessions/${encodeURIComponent(session.id)}/stop`,
              {},
            ).catch((error: unknown) => {
              if (
                !(error instanceof TunnelProviderError) ||
                error.code !== NOT_REMOTELY_STOPPABLE
              ) {
                throw error;
              }
            });
          }
        }
        next = listed?.next_page_uri ?? null;
      }
    },

    async revokeCredential(credentialId) {
      await call("DELETE", `/credentials/${encodeURIComponent(credentialId)}`);
    },

    releaseDomain,
  };
};
