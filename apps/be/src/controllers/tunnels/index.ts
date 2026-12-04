import { config } from "@config/index";
import {
  invalidBody,
  notFound,
  parseBody,
  requireScope,
} from "@controllers/shared";
import { appLogger } from "@logger/index";
import { getTunnelProvider } from "@services/tunnels/index";
import { isUniqueViolation } from "@utils/prisma-errors";
import {
  generateTunnelLabel,
  generateTunnelProbeToken,
  hashSecret,
  secretMatches,
} from "@utils/secrets";
import { probeTunnel } from "@utils/tunnel-probe";
import type { FastifyReply, FastifyRequest, RouteHandler } from "fastify";
import { closeTunnel } from "./lifecycle";
import {
  activateTunnel,
  countLiveTunnels,
  extendLease,
  findSandboxTarget,
  findSessionTunnel,
  insertTunnel,
  recordProvision,
  type TunnelRow,
} from "./repository";
import { ActivateTunnelSchema, CreateTunnelSchema } from "./schema";

const seconds = (value: number) => value * 1000;

const heartbeatSeconds = () =>
  Math.max(5, Math.floor(config.tunnels.leaseSeconds / 3));

export const sandboxOnly = (reply: FastifyReply) =>
  reply.code(422).send({
    error: "tunnel_environment_not_supported",
    message: "Tunneling is only available in the Sandbox environment.",
  });

const expired = (reply: FastifyReply) =>
  reply.code(410).send({
    error: "tunnel_expired",
    message: "This tunnel has ended. Start a new one with `4mica tunnel`.",
  });

const requireCliScope = (
  request: FastifyRequest,
  reply: FastifyReply,
  { creating }: { creating: boolean },
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return null;
  }
  if (!request.cliSession) {
    reply.code(403).send({
      error: "cli_session_required",
      message: "Tunnels belong to a CLI session. Use `4mica tunnel`.",
    });
    return null;
  }
  if (creating && scope.environment !== "SANDBOX") {
    sandboxOnly(reply);
    return null;
  }
  return { ...scope, sessionId: request.cliSession.id };
};

const view = (row: TunnelRow) => ({
  id: row.id,
  status: row.status,
  url: row.tunnelUrl,
  field: row.field,
  leaseExpiresAt: row.leaseExpiresAt,
  expiresAt: row.expiresAt,
  activatedAt: row.activatedAt,
});

export const createTunnelHandler: RouteHandler = async (request, reply) => {
  const scope = requireCliScope(request, reply, { creating: true });
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(CreateTunnelSchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const provider = getTunnelProvider();
  if (!provider) {
    return reply.code(503).send({
      error: "tunnels_unavailable",
      message: "Tunnels are not enabled on this platform.",
    });
  }

  const kind = parsed.data.agent ? "agent" : "listing";
  const slug = (parsed.data.agent ?? parsed.data.api) as string;
  const target = await findSandboxTarget(scope.ownerId, kind, slug);
  if (!target) {
    return notFound(reply, kind === "agent" ? "sandbox agent" : "sandbox API");
  }

  if ((await countLiveTunnels(scope.ownerId)) >= config.tunnels.maxActive) {
    return reply.code(429).send({
      error: "tunnel_quota_exceeded",
      message: `You already have ${config.tunnels.maxActive} tunnels open. Stop one first.`,
    });
  }

  const now = Date.now();
  const domain = `${generateTunnelLabel()}.${config.tunnels.domainSuffix}`;
  const probeToken = generateTunnelProbeToken();

  let row: TunnelRow;
  try {
    row = await insertTunnel({
      ownerId: scope.ownerId,
      cliSessionId: scope.sessionId,
      environment: "SANDBOX",
      ...(kind === "agent" ? { agentId: target.id } : { listingId: target.id }),
      field: parsed.data.field,
      domain,
      tunnelUrl: `https://${domain}`,
      probeTokenHash: hashSecret(probeToken),
      leaseExpiresAt: new Date(now + seconds(config.tunnels.leaseSeconds)),
      expiresAt: new Date(now + seconds(config.tunnels.maxSeconds)),
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return reply.code(409).send({
        error: "tunnel_already_active",
        message: "That endpoint already has a tunnel open. Stop it first.",
      });
    }
    throw error;
  }

  let authtoken: string;
  try {
    const provisioned = await provider.provision(
      domain,
      `4mica tunnel ${row.id}`,
    );
    authtoken = provisioned.authtoken;
    row = await recordProvision(row.id, {
      providerCredentialId: provisioned.credentialId,
      providerDomainId: provisioned.domainId,
    });
  } catch (error) {
    appLogger.error("Tunnel provisioning failed", {
      userId: scope.ownerId,
      tunnelId: row.id,
      error: error instanceof Error ? error.message : String(error),
    });
    await closeTunnel(row.id, "provision_failed");
    return reply.code(502).send({
      error: "tunnel_provision_failed",
      message: "The tunnel provider could not open a tunnel. Try again.",
    });
  }

  if (row.status !== "PENDING") {
    await closeTunnel(row.id, "closed");
    return expired(reply);
  }

  appLogger.info("Tunnel created", {
    userId: scope.ownerId,
    tunnelId: row.id,
    kind,
    targetId: target.id,
    field: row.field,
  });

  return reply.code(201).send({
    ...view(row),
    domain: row.domain,
    authtoken,
    probeToken,
    leaseSeconds: config.tunnels.leaseSeconds,
    heartbeatSeconds: heartbeatSeconds(),
  });
};

const sessionTunnel = async (request: FastifyRequest, reply: FastifyReply) => {
  const scope = requireCliScope(request, reply, { creating: false });
  if (!scope) {
    return null;
  }
  const { id } = request.params as { id: string };
  const row = await findSessionTunnel(id, scope.ownerId, scope.sessionId);
  if (!row) {
    notFound(reply, "tunnel");
    return null;
  }
  return { scope, row };
};

export const activateTunnelHandler: RouteHandler = async (request, reply) => {
  const found = await sessionTunnel(request, reply);
  if (!found) {
    return reply;
  }
  const { scope, row } = found;

  const parsed = parseBody(ActivateTunnelSchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }
  if (!secretMatches(parsed.data.probeToken, row.probeTokenHash)) {
    return invalidBody(reply, [
      { path: "probeToken", message: "does not belong to this tunnel" },
    ]);
  }

  if (row.status !== "PENDING") {
    return row.status === "ACTIVE" ? reply.send(view(row)) : expired(reply);
  }

  if (!(await probeTunnel(row.tunnelUrl, parsed.data.probeToken))) {
    return reply.code(409).send({
      error: "tunnel_unreachable",
      message:
        "The tunnel did not answer. Nothing was changed; check that the cli is still running.",
    });
  }

  const now = new Date();
  const activation = await activateTunnel(
    row,
    now,
    new Date(
      Math.min(
        now.getTime() + seconds(config.tunnels.leaseSeconds),
        row.expiresAt.getTime(),
      ),
    ),
  );

  if (!activation.ok) {
    if (activation.reason === "target_gone") {
      await closeTunnel(row.id, "target_deleted");
      return notFound(reply, "sandbox target");
    }
    return expired(reply);
  }

  appLogger.info("Tunnel activated", {
    userId: scope.ownerId,
    tunnelId: row.id,
  });
  return reply.send(view(activation.row));
};

export const heartbeatTunnelHandler: RouteHandler = async (request, reply) => {
  const found = await sessionTunnel(request, reply);
  if (!found) {
    return reply;
  }
  const { scope, row } = found;

  const now = new Date();
  const leaseExpiresAt = new Date(
    Math.min(
      now.getTime() + seconds(config.tunnels.leaseSeconds),
      row.expiresAt.getTime(),
    ),
  );
  const extended = await extendLease(
    row.id,
    scope.ownerId,
    scope.sessionId,
    now,
    leaseExpiresAt,
  );

  return extended
    ? reply.send({ ...view(row), leaseExpiresAt })
    : expired(reply);
};

export const closeTunnelHandler: RouteHandler = async (request, reply) => {
  const found = await sessionTunnel(request, reply);
  if (!found) {
    return reply;
  }

  await closeTunnel(found.row.id, "closed");
  appLogger.info("Tunnel stopped", {
    userId: found.scope.ownerId,
    tunnelId: found.row.id,
  });
  return reply.code(204).send();
};
