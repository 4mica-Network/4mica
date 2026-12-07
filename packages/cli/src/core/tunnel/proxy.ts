import {
  createServer,
  request as forward,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

export const PROBE_HEADER = "x-4mica-tunnel-probe";
export const PROBE_ANSWER = "x-4mica-tunnel";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export interface ProxyTarget {
  host: string;
  port: number;
}

export interface ProxiedRequest {
  method: string;
  path: string;
  status: number;
  ms: number;
}

export interface LocalProxy {
  host: string;
  port: number;
  close(): Promise<void>;
}

const withoutHopByHop = (headers: IncomingHttpHeaders): IncomingHttpHeaders => {
  const named = new Set(
    String(headers.connection ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !HOP_BY_HOP.has(name) && !named.has(name),
    ),
  );
};

export const pathOnly = (url: string | undefined): string =>
  (url ?? "/").split("?")[0] || "/";

const hostHeader = ({ host, port }: ProxyTarget) =>
  `${host.includes(":") ? `[${host}]` : host}:${port}`;

export async function startProxy(
  target: ProxyTarget,
  probeToken: string,
  onRequest: (entry: ProxiedRequest) => void = () => {},
  bind = "127.0.0.1",
): Promise<LocalProxy> {
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const started = Date.now();
    const done = (status: number) =>
      onRequest({
        method: req.method ?? "GET",
        path: pathOnly(req.url),
        status,
        ms: Date.now() - started,
      });

    if (req.headers[PROBE_HEADER] === probeToken) {
      res.writeHead(204, { [PROBE_ANSWER]: "ok", "cache-control": "no-store" });
      res.end();
      return;
    }

    const headers = withoutHopByHop(req.headers);
    delete headers[PROBE_HEADER];
    const forwardedHost = req.headers.host;
    headers.host = hostHeader(target);
    if (forwardedHost) headers["x-forwarded-host"] = forwardedHost;
    headers["x-forwarded-proto"] = "https";

    const upstream = forward({
      host: target.host,
      port: target.port,
      method: req.method,
      path: req.url,
      headers,
    });

    upstream.on("response", (answer) => {
      res.writeHead(
        answer.statusCode ?? 502,
        answer.statusMessage,
        withoutHopByHop(answer.headers),
      );
      res.flushHeaders();
      answer.pipe(res);
      answer.on("end", () => done(answer.statusCode ?? 502));
    });

    upstream.on("error", () => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      res.end(
        `4mica tunnel: nothing answered on ${hostHeader(target)}; is your server running?\n`,
      );
      done(502);
    });

    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });

    req.pipe(upstream);
  };

  const server: Server = createServer(handle);
  server.keepAliveTimeout = 65_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, bind, () => resolve());
  });

  const bound = server.address() as AddressInfo;
  return {
    host: bound.address,
    port: bound.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
