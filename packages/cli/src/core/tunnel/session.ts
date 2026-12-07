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
    await bounded(
      session.close().catch(() => {}),
      LISTENER_CLOSE_MS,
    );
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
  listenerCloseMs?: number;
  heartbeatTimeoutMs?: number;
  connectTimeoutMs?: number;
  activateTimeoutMs?: number;
}

const CLOSE_ATTEMPTS = 3;
export const CLOSE_DEADLINE_MS = 10_000;
const LISTENER_CLOSE_MS = 3_000;
const HEARTBEAT_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 30_000;
const ACTIVATE_TIMEOUT_MS = 30_000;

const stoppedWhileStarting = () =>
  failure("the tunnel was stopped before it finished starting", {
    code: "TUNNEL_STOPPED",
    suggestions: ["start it again with `4mica tunnel`"],
  });

const connectTimedOut = (ms: number) =>
  failure(`ngrok did not connect within ${Math.round(ms / 1000)}s`, {
    code: "TUNNEL_CONNECT_TIMEOUT",
    retryable: true,
    suggestions: ["check your network, then start it again"],
  });

const withinOrRelease = <T extends Listener>(
  work: Promise<T>,
  ms: number,
): Promise<T> =>
  new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(connectTimedOut(ms));
    }, ms);
    work.then(
      (listener) => {
        clearTimeout(timer);
        if (late) {
          void bounded(
            listener.close().catch(() => {}),
            LISTENER_CLOSE_MS,
          );
        } else {
          resolve(listener);
        }
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

const bounded = (work: Promise<unknown>, ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    void work.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });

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

  const locals: {
    proxy?: () => Promise<void>;
    listener?: () => Promise<void>;
  } = {};
  const releaseLocals = async () => {
    const { proxy, listener } = locals;
    locals.proxy = undefined;
    locals.listener = undefined;
    await Promise.all([
      proxy?.().catch(() => {}),
      listener &&
        bounded(
          listener().catch(() => {}),
          options.listenerCloseMs ?? LISTENER_CLOSE_MS,
        ),
    ]);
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

  let closing: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let deadline: NodeJS.Timeout | undefined;
  let inFlight: AbortController | undefined;

  const starting = new AbortController();

  const close = () => {
    closing ??= (async () => {
      starting.abort();
      clearInterval(timer);
      clearTimeout(deadline);
      inFlight?.abort();
      await releaseLocals();
      await closeRemote();
      finish("stopped");
    })();
    return closing;
  };

  const end = (why: TunnelEnd) => {
    finish(why);
    void close();
  };

  const stopIfClosing = () => {
    if (closing) throw stoppedWhileStarting();
  };

  let activatedAt: number;
  try {
    const proxy = await startProxy(
      local,
      created.probeToken,
      options.onRequest,
    );
    locals.proxy = () => proxy.close();
    stopIfClosing();
    const listener = await withinOrRelease(
      connect({
        addr: `127.0.0.1:${proxy.port}`,
        authtoken: created.authtoken,
        domain: created.domain,
        onStopped: () => end("closed_by_platform"),
      }),
      options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS,
    );
    locals.listener = () => listener.close();
    stopIfClosing();
    activatedAt = Date.now();
    await api(platform, `${path}/activate`, {
      method: "POST",
      token,
      body: { probeToken: created.probeToken },
      signal: AbortSignal.any([
        starting.signal,
        AbortSignal.timeout(options.activateTimeoutMs ?? ACTIVATE_TIMEOUT_MS),
      ]),
    });
    stopIfClosing();
  } catch (error) {
    await releaseLocals();
    if (closing) {
      await closing;
      throw stoppedWhileStarting();
    }
    await closeRemote();
    throw error;
  }

  const leaseMs = Math.max(1, created.leaseSeconds) * 1000;
  const heartbeatMs = Math.max(1, created.heartbeatSeconds) * 1000;
  const absoluteEnd = Date.parse(created.expiresAt);
  let confirmedUntil = activatedAt + leaseMs;

  const armDeadline = () => {
    clearTimeout(deadline);
    const until = Number.isNaN(absoluteEnd)
      ? confirmedUntil
      : Math.min(confirmedUntil, absoluteEnd);
    deadline = setTimeout(
      () => end("expired"),
      Math.max(0, until - Date.now()),
    );
  };

  const beat = async () => {
    if (inFlight || closing) return;
    const controller = new AbortController();
    inFlight = controller;
    const sentAt = Date.now();
    const timeout = setTimeout(
      () => controller.abort(),
      options.heartbeatTimeoutMs ?? Math.min(heartbeatMs, HEARTBEAT_TIMEOUT_MS),
    );
    try {
      const answer = await request(platform, `${path}/heartbeat`, {
        method: "POST",
        token,
        signal: controller.signal,
      });
      if (answer.status >= 200 && answer.status < 300) {
        confirmedUntil = sentAt + leaseMs;
        armDeadline();
      } else if (answer.status === 410 || answer.status === 404) {
        end("expired");
      } else if (answer.status === 401 || answer.status === 403) {
        end("session_revoked");
      } else {
        warn(apiError(platform, answer).message);
      }
    } catch {
      if (!closing) warn("missed a heartbeat; retrying");
    } finally {
      clearTimeout(timeout);
      if (inFlight === controller) inFlight = undefined;
    }
  };

  armDeadline();
  timer = setInterval(() => void beat(), heartbeatMs);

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
