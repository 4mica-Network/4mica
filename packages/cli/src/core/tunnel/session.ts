import { failure } from "../../errors.js";
import {
  type ApiResponse,
  api,
  apiError,
  type Platform,
  request,
} from "../platform.js";
import { type ProxiedRequest, type ProxyTarget, startProxy } from "./proxy.js";

export type TunnelTargetKind = "agent" | "api";
export type TunnelField = "ENDPOINT" | "X402_ENDPOINT";

export interface CreatedTunnel {
  id: string;
  status: string;
  url: string;
  domain: string;
  field: TunnelField;
  authtoken: string;
  probeToken: string;
  leaseSeconds: number;
  heartbeatSeconds: number;
  expiresAt: string;
}

export interface Listener {
  close(): Promise<void>;
}

export type Connect = (options: {
  addr: string;
  authtoken: string;
  domain: string;
  onStopped: () => void;
}) => Promise<Listener>;

export const ngrokConnect: Connect = async ({
  addr,
  authtoken,
  domain,
  onStopped,
}) => {
  const ngrok = await import("@ngrok/ngrok");
  const holder: { session?: { close(): Promise<void> } } = {};
  const session = await new ngrok.SessionBuilder()
    .authtoken(authtoken)
    .handleStopCommand(() => {
      setImmediate(() => {
        void holder.session?.close().catch(() => {});
        onStopped();
      });
    })
    .connect();
  holder.session = session;
  try {
    await session
      .httpEndpoint()
      .domain(domain)
      .listenAndForward(`http://${addr}`);
  } catch (error) {
    await session.close().catch(() => {});
    throw error;
  }
  return { close: () => session.close() };
};

export type TunnelEnd =
  | "stopped"
  | "expired"
  | "session_revoked"
  | "closed_by_platform";

export interface OpenTunnel {
  id: string;
  url: string;
  field: TunnelField;
  expiresAt: string;
  ended: Promise<TunnelEnd>;
  close(): Promise<void>;
}

export interface OpenTunnelOptions {
  platform: Platform;
  token: string;
  target: { kind: TunnelTargetKind; slug: string };
  field: TunnelField;
  local: ProxyTarget;
  onRequest?: (entry: ProxiedRequest) => void;
  onWarning?: (message: string) => void;
  connect?: Connect;
  closeDeadlineMs?: number;
}

const CLOSE_ATTEMPTS = 3;
export const CLOSE_DEADLINE_MS = 10_000;

export async function openTunnel(
  options: OpenTunnelOptions,
): Promise<OpenTunnel> {
  const { platform, token, target, field, local } = options;
  const warn = options.onWarning ?? (() => {});
  const connect = options.connect ?? ngrokConnect;

  const created = await api<CreatedTunnel>(platform, "/v1/tunnels", {
    method: "POST",
    token,
    body: { [target.kind]: target.slug, field },
  });
  const path = `/v1/tunnels/${encodeURIComponent(created.id)}`;

  let finish: (end: TunnelEnd) => void = () => {};
  const ended = new Promise<TunnelEnd>((resolve) => {
    finish = resolve;
  });

  const locals: (() => Promise<void>)[] = [];
  const releaseLocals = async () => {
    for (const release of locals.splice(0).reverse()) {
      await release().catch(() => {});
    }
  };

  const closeRemote = async () => {
    const deadline = AbortSignal.timeout(
      options.closeDeadlineMs ?? CLOSE_DEADLINE_MS,
    );
    let last: ApiResponse | undefined;
    for (
      let attempt = 0;
      attempt < CLOSE_ATTEMPTS && !deadline.aborted;
      attempt += 1
    ) {
      try {
        last = await request(platform, path, {
          method: "DELETE",
          token,
          signal: deadline,
        });
        if (last.status === 204 || last.status === 404) return;
        if (last.status < 500) break;
      } catch {}
    }
    warn(
      "could not tell the platform the tunnel stopped; it ends on its own when its lease runs out",
    );
    if (last) warn(apiError(platform, last).message);
  };

  try {
    const proxy = await startProxy(
      local,
      created.probeToken,
      options.onRequest,
    );
    locals.push(() => proxy.close());
    const listener = await connect({
      addr: `127.0.0.1:${proxy.port}`,
      authtoken: created.authtoken,
      domain: created.domain,
      onStopped: () => finish("closed_by_platform"),
    });
    locals.push(() => listener.close());
    await api(platform, `${path}/activate`, {
      method: "POST",
      token,
      body: { probeToken: created.probeToken },
    });
  } catch (error) {
    await releaseLocals();
    await closeRemote();
    throw error;
  }

  const beat = async () => {
    try {
      const answer = await request(platform, `${path}/heartbeat`, {
        method: "POST",
        token,
      });
      if (answer.status === 410) finish("expired");
      else if (answer.status === 401) finish("session_revoked");
      else if (answer.status >= 400) {
        warn(apiError(platform, answer).message);
      }
    } catch {
      warn("missed a heartbeat; retrying");
    }
  };
  const timer = setInterval(
    () => void beat(),
    Math.max(1, created.heartbeatSeconds) * 1000,
  );

  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= (async () => {
      clearInterval(timer);
      await releaseLocals();
      await closeRemote();
      finish("stopped");
    })();
    return closing;
  };

  return {
    id: created.id,
    url: created.url,
    field: created.field,
    expiresAt: created.expiresAt,
    ended,
    close,
  };
}

export const sandboxOnly = () =>
  failure("Tunneling is only available in the Sandbox environment.", {
    code: "TUNNEL_ENVIRONMENT_NOT_SUPPORTED",
    suggestions: [
      "switch with `4mica env use sandbox`, or pass --env sandbox",
      "production endpoints are never tunnelled",
    ],
  });
