import { type TunnelProvider, TunnelProviderError } from "./provider";

const API = "https://api.ngrok.com";
const TIMEOUT_MS = 10_000;
const MAX_PAGES = 20;
const PAGE_SIZE = 100;
const STOP_CHECKS = 5;
const STOP_CHECK_MS = 1_000;
const NOT_REMOTELY_STOPPABLE = "ERR_NGROK_805";

interface NgrokDomain {
  id: string;
  domain: string;
  description?: string;
}

interface NgrokCredential {
  id: string;
  description?: string;
}

interface NgrokSession {
  id: string;
  credential?: { id?: string } | null;
}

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

type Page<K extends string, T> = { [key in K]?: T[] } & {
  next_page_uri?: string | null;
};

const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export const ngrokProvider = (
  apiKey: string,
  send: typeof fetch = fetch,
  wait: (ms: number) => Promise<void> = pause,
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

  const everything = async <K extends string, T>(
    path: string,
    key: K,
  ): Promise<T[]> => {
    const items: T[] = [];
    let next: string | null = `${path}?limit=${PAGE_SIZE}`;
    for (let page = 0; next; page += 1) {
      if (page === MAX_PAGES) {
        throw new TunnelProviderError(
          `ngrok listed more than ${MAX_PAGES * PAGE_SIZE} ${key}; refusing to treat a partial list as complete`,
        );
      }
      const listed: Page<K, T> | null = await call<Page<K, T>>("GET", next);
      items.push(...((listed?.[key] as T[] | undefined) ?? []));
      next = listed?.next_page_uri ?? null;
    }
    return items;
  };

  return {
    async reserveDomain(domain, description) {
      const reserved = await call<{ id: string; domain: string }>(
        "POST",
        "/reserved_domains",
        { domain, description },
      );
      if (!reserved?.id) {
        throw new TunnelProviderError("ngrok reserved no domain");
      }
      return { id: reserved.id, domain: reserved.domain };
    },

    async createCredential(domain, description) {
      const credential = await call<{ id: string; token: string }>(
        "POST",
        "/credentials",
        { description, acl: [`bind:${domain}`] },
      );
      if (!credential?.id || !credential.token) {
        throw new TunnelProviderError("ngrok returned no authtoken");
      }
      return { id: credential.id, authtoken: credential.token };
    },

    async findDomain(domain) {
      const domains = await everything<"reserved_domains", NgrokDomain>(
        "/reserved_domains",
        "reserved_domains",
      );
      return (
        domains.find((candidate) => candidate.domain === domain)?.id ?? null
      );
    },

    async findCredentials(description) {
      const credentials = await everything<"credentials", NgrokCredential>(
        "/credentials",
        "credentials",
      );
      return credentials
        .filter((candidate) => candidate.description === description)
        .map((candidate) => candidate.id);
    },

    async stopSessions(credentialId) {
      const connected = async () =>
        (
          await everything<"tunnel_sessions", NgrokSession>(
            "/tunnel_sessions",
            "tunnel_sessions",
          )
        ).filter((session) => session.credential?.id === credentialId);

      let sessions = await connected();
      const requested = sessions.length;
      let refused = 0;
      for (const session of sessions) {
        try {
          await call(
            "POST",
            `/tunnel_sessions/${encodeURIComponent(session.id)}/stop`,
            {},
          );
        } catch (error) {
          if (!(error instanceof TunnelProviderError)) {
            throw error;
          }
          if (error.code === NOT_REMOTELY_STOPPABLE) {
            refused += 1;
          } else if (error.status !== 404) {
            throw error;
          }
        }
      }
      for (
        let check = 0;
        sessions.length > 0 && check < STOP_CHECKS;
        check += 1
      ) {
        await wait(STOP_CHECK_MS);
        sessions = await connected();
      }
      return { requested, refused, remaining: sessions.length };
    },

    async listOwned(descriptionPrefix) {
      const owned = (items: { id: string; description?: string }[]) =>
        items.flatMap((item) =>
          item.description?.startsWith(descriptionPrefix)
            ? [{ id: item.id, description: item.description }]
            : [],
        );
      const [credentials, domains] = await Promise.all([
        everything<"credentials", NgrokCredential>(
          "/credentials",
          "credentials",
        ),
        everything<"reserved_domains", NgrokDomain>(
          "/reserved_domains",
          "reserved_domains",
        ),
      ]);
      return { credentials: owned(credentials), domains: owned(domains) };
    },

    async revokeCredential(credentialId) {
      await call("DELETE", `/credentials/${encodeURIComponent(credentialId)}`);
    },

    async releaseDomain(domainId) {
      await call("DELETE", `/reserved_domains/${encodeURIComponent(domainId)}`);
    },
  };
};
