import {
  type ProvisionedTunnel,
  type TunnelProvider,
  TunnelProviderError,
} from "./provider";

const API = "https://api.ngrok.com";
const TIMEOUT_MS = 10_000;
const MAX_PAGES = 20;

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
      throw new TunnelProviderError(
        `ngrok answered ${response.status} to ${method} ${new URL(path, API).pathname}`,
        response.status,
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
            );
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
