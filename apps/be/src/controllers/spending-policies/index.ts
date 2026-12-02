import type { ProjectRole } from "@4mica/db";
import { effectiveProjectRole } from "@auth/permissions";
import type { Tenant } from "@auth/tenant";
import { MAX_OFFSET } from "@controllers/schema-primitives";
import {
  invalidBody,
  notFound,
  parseBody,
  requireTenant,
  withAudit,
} from "@controllers/shared";
import type { FastifyReply, FastifyRequest, RouteHandler } from "fastify";
import {
  createPolicy,
  deletePolicy,
  findAgentTarget,
  findPolicy,
  listPolicies,
  type PolicyRow,
  toPolicy,
  updatePolicy,
  usageForPolicies,
} from "./repository";
import {
  type CreateSpendingPolicyInput,
  CreateSpendingPolicySchema,
  ListSpendingPoliciesQuerySchema,
  limitIssues,
  UpdateSpendingPolicySchema,
} from "./schema";

const idOf = (request: FastifyRequest): string =>
  (request.params as { id: string }).id;

const visibleTo = (
  tenant: Tenant,
  project: {
    restricted: boolean;
    members: { role: ProjectRole }[];
  } | null,
): boolean =>
  project !== null &&
  effectiveProjectRole({
    orgRole: tenant.role,
    customProjectRole: tenant.custom?.projectRole ?? null,
    projectRole: project.members[0]?.role ?? null,
    restricted: project.restricted,
  }) !== null;

const respond = async (
  reply: FastifyReply,
  tenant: Tenant,
  row: PolicyRow,
  code = 200,
) => {
  const usage = await usageForPolicies(tenant.orgId, [row]);
  return reply.code(code).send(toPolicy(row, usage.get(row.id) ?? null));
};

const loadPolicy = async (
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<{ tenant: Tenant; row: PolicyRow } | null> => {
  const tenant = await requireTenant(request, reply, "finance.manage");
  if (!tenant) {
    return null;
  }
  const row = await findPolicy(tenant.orgId, idOf(request));
  if (!row) {
    notFound(reply, "spending policy");
    return null;
  }
  return { tenant, row };
};

const nullable = <T>(value: T | null | undefined): T | null => value ?? null;

type Target =
  | { ok: true; projectId: string | null; agentId: string | null }
  | { ok: false };

const resolveTarget = async (
  reply: FastifyReply,
  tenant: Tenant,
  data: CreateSpendingPolicyInput,
): Promise<Target> => {
  const hasAgent = data.agentId !== undefined && data.agentId !== null;
  if (data.scope === "AGENT" && !hasAgent) {
    invalidBody(reply, [
      { path: "agentId", message: "is required for an AGENT policy" },
    ]);
    return { ok: false };
  }
  if (data.scope === "ORGANIZATION") {
    if (hasAgent) {
      invalidBody(reply, [
        {
          path: "agentId",
          message: "must be empty for an ORGANIZATION policy",
        },
      ]);
      return { ok: false };
    }
    return { ok: true, projectId: null, agentId: null };
  }

  const agent = await findAgentTarget(
    tenant.orgId,
    tenant.userId,
    data.agentId as string,
  );
  if (!agent || !visibleTo(tenant, agent.project)) {
    notFound(reply, "agent");
    return { ok: false };
  }
  return { ok: true, projectId: agent.projectId, agentId: agent.id };
};

export const listSpendingPoliciesHandler: RouteHandler = async (
  request,
  reply,
) => {
  const tenant = await requireTenant(request, reply, "finance.read");
  if (!tenant) {
    return reply;
  }

  const parsed = parseBody(ListSpendingPoliciesQuerySchema, request.query);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const { page, limit, ...filter } = parsed.data;
  if ((page - 1) * limit > MAX_OFFSET) {
    return invalidBody(reply, [
      { path: "page", message: "is beyond the last page" },
    ]);
  }

  const { rows, total } = await listPolicies(tenant.orgId, filter, {
    page,
    limit,
  });
  const usage = await usageForPolicies(tenant.orgId, rows);
  return reply.send({
    items: rows.map((row) => toPolicy(row, usage.get(row.id) ?? null)),
    total,
    page,
    limit,
  });
};

export const getSpendingPolicyHandler: RouteHandler = async (
  request,
  reply,
) => {
  const tenant = await requireTenant(request, reply, "finance.read");
  if (!tenant) {
    return reply;
  }
  const row = await findPolicy(tenant.orgId, idOf(request));
  if (!row) {
    return notFound(reply, "spending policy");
  }
  return respond(reply, tenant, row);
};

export const createSpendingPolicyHandler: RouteHandler = async (
  request,
  reply,
) => {
  const tenant = await requireTenant(request, reply, "finance.manage");
  if (!tenant) {
    return reply;
  }

  const parsed = parseBody(CreateSpendingPolicySchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }
  const data = parsed.data;

  const target = await resolveTarget(reply, tenant, data);
  if (!target.ok) {
    return reply;
  }

  const values = {
    name: data.name,
    scope: data.scope,
    projectId: target.projectId,
    agentId: target.agentId,
    network: data.network,
    assetAddress: nullable(data.assetAddress),
    dailyLimit: nullable(data.dailyLimit),
    monthlyLimit: nullable(data.monthlyLimit),
    alertThresholds: data.alertThresholds ?? [80, 100],
    enabled: data.enabled ?? true,
  };

  const issues = limitIssues(values);
  if (issues.length > 0) {
    return invalidBody(reply, issues);
  }

  const row = await withAudit(
    request,
    tenant,
    (tx) =>
      createPolicy(
        { ...values, organizationId: tenant.orgId, createdById: tenant.userId },
        tx,
      ),
    (created) => ({
      action: "spending_policy.created",
      projectId: created.projectId,
      targetType: "spending_policy",
      targetId: created.id,
      metadata: values,
    }),
  );

  return respond(reply, tenant, row, 201);
};

export const updateSpendingPolicyHandler: RouteHandler = async (
  request,
  reply,
) => {
  const loaded = await loadPolicy(request, reply);
  if (!loaded) {
    return reply;
  }
  const { tenant, row } = loaded;

  const parsed = parseBody(UpdateSpendingPolicySchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const changes = Object.fromEntries(
    Object.entries(parsed.data).filter(([, value]) => value !== undefined),
  ) as typeof parsed.data;

  const current = toPolicy(row, null);
  const issues = limitIssues({
    dailyLimit:
      changes.dailyLimit !== undefined
        ? changes.dailyLimit
        : current.dailyLimit,
    monthlyLimit:
      changes.monthlyLimit !== undefined
        ? changes.monthlyLimit
        : current.monthlyLimit,
  });
  if (issues.length > 0) {
    return invalidBody(reply, issues);
  }

  const updated = await withAudit(
    request,
    tenant,
    (tx) => updatePolicy(tenant.orgId, row.id, changes, tx),
    (policy) =>
      policy && {
        action: "spending_policy.updated",
        projectId: policy.projectId,
        targetType: "spending_policy",
        targetId: policy.id,
        metadata: { changes },
      },
  );
  if (!updated) {
    return notFound(reply, "spending policy");
  }

  return respond(reply, tenant, updated);
};

export const deleteSpendingPolicyHandler: RouteHandler = async (
  request,
  reply,
) => {
  const loaded = await loadPolicy(request, reply);
  if (!loaded) {
    return reply;
  }
  const { tenant, row } = loaded;

  const deleted = await withAudit(
    request,
    tenant,
    (tx) => deletePolicy(tenant.orgId, row.id, tx),
    (found) =>
      found
        ? {
            action: "spending_policy.deleted",
            projectId: row.projectId,
            targetType: "spending_policy",
            targetId: row.id,
            metadata: { name: row.name },
          }
        : null,
  );
  if (!deleted) {
    return notFound(reply, "spending policy");
  }

  return reply.code(204).send();
};
