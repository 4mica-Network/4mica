import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";
import { verifyMessage } from "viem";
import { type MockServer, mockServer } from "./spawn.js";

export interface MockPlatform extends MockServer {
  polls: string[];
  tokens: Set<string>;
  kinds: Map<string, "DEVICE" | "TOKEN">;
  sessionScopes: string[];
  sessionDown?: boolean;
  revokeFails?: boolean;
  scope?: string;
  bearers: string[];
  wallets: { id: string; label: string; address: string; network: string }[];
  environments: (string | undefined)[];
  tunnelCalls: string[];
  tunnelStatus: Record<string, number>;
  tunnelHangs: Set<string>;
  tunnelLease: {
    leaseSeconds?: number;
    heartbeatSeconds?: number;
    expiresAt?: string;
  };
  tunnelInFlight: number;
  tunnelMaxInFlight: number;
  agents: Record<string, Record<string, unknown>[]>;
  challenge?: string;
  clientName?: string;
}

export const ACCOUNT = {
  id: "019fce62-0000-7000-8000-000000000000",
  email: "ada@example.com",
  name: "Ada Lovelace",
  username: "ada",
};

export const GRANTED = "4mica_cli_granted-by-the-device-flow";

const NONCE = "nonce-1";

export const linkMessage = (
  address: string,
  over: {
    chainId?: number;
    domain?: string;
    uri?: string;
    userId?: string;
    expiresInMs?: number;
  } = {},
) => {
  const now = Date.now();
  const domain = over.domain ?? "app.4mica.io";
  return [
    `${domain} wants you to sign in with your Ethereum account:`,
    address,
    "",
    "Link this wallet to your 4Mica account. This does not authorize any transfer of funds.",
    "",
    `URI: ${over.uri ?? `https://${domain}`}`,
    "Version: 1",
    `Chain ID: ${over.chainId ?? 84532}`,
    `Nonce: ${NONCE}`,
    `Issued At: ${new Date(now).toISOString()}`,
    `Expiration Time: ${new Date(now + (over.expiresInMs ?? 300_000)).toISOString()}`,
    "Resources:",
    "- urn:4mica:purpose:wallet-link",
    `- urn:4mica:user:${over.userId ?? ACCOUNT.id}`,
  ].join("\n");
};

export async function mockPlatform(): Promise<MockPlatform> {
  const state = {
    polls: [],
    tokens: new Set<string>(),
    kinds: new Map(),
    sessionScopes: [
      "account:read",
      "agents:read",
      "wallets:read",
      "wallets:link",
      "wallets:unlink",
    ],
    bearers: [],
    wallets: [],
    environments: [],
    tunnelCalls: [],
    tunnelStatus: {},
    tunnelHangs: new Set(),
    tunnelLease: {},
    tunnelInFlight: 0,
    tunnelMaxInFlight: 0,
    agents: { sandbox: [], production: [] },
  } as unknown as MockPlatform;
  let issued = "";

  const send = (res: ServerResponse, status: number, body?: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(body === undefined ? "" : JSON.stringify(body));
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://mock");
    const route = `${req.method} ${url.pathname}`;
    const raw = await text(req);
    const body = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    const bearer = req.headers.authorization?.replace(/^Bearer /, "");
    if (bearer) state.bearers.push(bearer);
    const environment = req.headers["x-environment"] as string | undefined;
    state.environments.push(environment);

    if (route === "POST /v1/cli/device/code") {
      state.clientName = body.client_name;
      state.scope = body.scope;
      return send(res, 200, {
        device_code: "device-code-1",
        user_code: "BCDF-GHJK",
        verification_uri: "http://app.test/cli/authorize",
        verification_uri_complete:
          "http://app.test/cli/authorize?code=BCDF-GHJK",
        expires_in: 600,
        interval: 1,
      });
    }
    if (route === "POST /v1/cli/device/token") {
      const next = state.polls.shift() ?? "granted";
      if (next === "hang") {
        return;
      }
      if (next === "drop") {
        req.socket.destroy();
        return;
      }
      if (next === "grant-then-drop") {
        state.tokens.add(GRANTED);
        state.kinds.set(GRANTED, "DEVICE");
        state.polls.unshift("invalid_grant");
        req.socket.destroy();
        return;
      }
      if (next === "503" || next === "429") {
        res.writeHead(Number(next), {
          "content-type": "application/json",
          "retry-after": "1",
        });
        res.end(JSON.stringify({ error: "unavailable", message: next }));
        return;
      }
      if (next !== "granted") {
        return send(res, 400, { error: next, message: next });
      }
      state.tokens.add(GRANTED);
      state.kinds.set(GRANTED, "DEVICE");
      return send(res, 200, {
        access_token: GRANTED,
        token_type: "Bearer",
        expires_in: 7_776_000,
        scope: "account:read wallets:read wallets:link",
      });
    }

    if (!bearer || !state.tokens.has(bearer)) {
      return send(res, 401, { error: "unauthorized", message: "no" });
    }

    if (route === "GET /v1/cli/session") {
      if (state.sessionDown) {
        return send(res, 503, { error: "unavailable", message: "down" });
      }
      return send(res, 200, {
        user: ACCOUNT,
        session: {
          id: "session-1",
          kind: state.kinds.get(bearer) ?? "TOKEN",
          name: state.clientName ?? "ci",
          scopes: state.sessionScopes,
          createdAt: "2026-01-01T00:00:00.000Z",
          expiresAt: "2026-04-01T00:00:00.000Z",
        },
      });
    }
    if (route === "DELETE /v1/cli/session") {
      if (state.revokeFails) {
        return send(res, 500, { error: "internal", message: "boom" });
      }
      state.tokens.delete(bearer);
      return send(res, 204);
    }
    if (route === "GET /me/wallets") {
      const q = url.searchParams.get("q")?.toLowerCase();
      const page = Number(url.searchParams.get("page") ?? "1");
      const limit = Number(url.searchParams.get("limit") ?? "20");
      const matching = state.wallets.filter((w) => !q || w.address === q);
      return send(res, 200, {
        items: matching.slice((page - 1) * limit, page * limit),
        total: matching.length,
        page,
        limit,
      });
    }
    if (url.pathname.startsWith("/v1/tunnels")) {
      const action =
        req.method === "DELETE"
          ? "close"
          : (url.pathname.split("/")[4] ?? "create");
      state.tunnelCalls.push(action);
      if (action === "heartbeat") {
        state.tunnelInFlight += 1;
        state.tunnelMaxInFlight = Math.max(
          state.tunnelMaxInFlight,
          state.tunnelInFlight,
        );
        res.on("close", () => {
          state.tunnelInFlight -= 1;
        });
      }
      if (state.tunnelHangs.has(action)) return;
      if (action === "create" && environment !== "sandbox") {
        return send(res, 422, {
          error: "tunnel_environment_not_supported",
          message: "Tunneling is only available in the Sandbox environment.",
        });
      }
      const status =
        state.tunnelStatus[action] ??
        (action === "create" ? 201 : action === "close" ? 204 : 200);
      if (status >= 400) {
        return send(res, status, {
          error: `tunnel_${action}`,
          message: action,
        });
      }
      if (status === 204) return send(res, 204);
      return send(res, status, {
        id: "tunnel-1",
        status: action === "create" ? "PENDING" : "ACTIVE",
        url: "https://t1.ngrok.app",
        domain: "t1.ngrok.app",
        field: body.field ?? "ENDPOINT",
        authtoken: "ngrok-token",
        probeToken: "probe-token-0123456789",
        leaseSeconds: state.tunnelLease.leaseSeconds ?? 60,
        heartbeatSeconds: state.tunnelLease.heartbeatSeconds ?? 1,
        expiresAt:
          state.tunnelLease.expiresAt ??
          new Date(Date.now() + 3_600_000).toISOString(),
      });
    }
    if (route === "GET /me/agents") {
      if (!state.sessionScopes.includes("agents:read")) {
        return send(res, 403, {
          error: "insufficient_scope",
          message:
            "This CLI session is not allowed to do that (needs agents:read).",
        });
      }
      const items = state.agents[environment ?? "production"] ?? [];
      return send(res, 200, {
        items,
        total: items.length,
        page: 1,
        limit: 100,
      });
    }
    if (route === "POST /me/wallets/siwe-nonce") {
      issued = state.challenge ?? linkMessage(body.address);
      return send(res, 201, {
        nonce: NONCE,
        message: issued,
        expiresAt: "2026-01-01T00:05:00.000Z",
      });
    }
    if (route === "POST /me/wallets") {
      const address = body.address.toLowerCase();
      if (state.wallets.some((w) => w.address === address)) {
        return send(res, 409, {
          error: "wallet_already_linked",
          message: "You have already linked that address on this network.",
        });
      }
      const proven = await verifyMessage({
        address: body.address as `0x${string}`,
        message: issued,
        signature: body.signature as `0x${string}`,
      });
      if (!proven || body.nonce !== NONCE) {
        return send(res, 400, {
          error: "invalid_signature",
          message: "That signature does not match the address.",
        });
      }
      const wallet = {
        id: `wallet-${state.wallets.length + 1}`,
        label: body.label,
        address,
        network: body.network,
        role: "BOTH",
        status: "ACTIVE",
        isDefault: false,
        verifiedAt: "2026-01-01T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      state.wallets.push(wallet);
      return send(res, 201, wallet);
    }
    const removal = /^DELETE \/me\/wallets\/(.+)$/.exec(route);
    if (removal) {
      state.wallets = state.wallets.filter((w) => w.id !== removal[1]);
      return send(res, 204);
    }
    return send(res, 404, { error: "not_found", message: route });
  };

  const server = await mockServer((req, res) => void handle(req, res));
  return Object.assign(state, server);
}
