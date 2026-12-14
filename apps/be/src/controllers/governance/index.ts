import { requireRecentAuth } from "@auth/security";
import {
  invalidBody,
  parseBody,
  requireTenant,
  withAudit,
} from "@controllers/shared";
import type { RouteHandler } from "fastify";
import { getGovernance, nonMembers, saveGovernance } from "./repository";
import { UpdateGovernanceSchema } from "./schema";

export const getGovernanceHandler: RouteHandler = async (request, reply) => {
  const tenant = await requireTenant(request, reply, "finance.read");
  if (!tenant) {
    return reply;
  }

  return reply.send(await getGovernance(tenant.orgId));
};

export const updateGovernanceHandler: RouteHandler = async (request, reply) => {
  const tenant = await requireTenant(request, reply, "governance.manage");
  if (!tenant || !(await requireRecentAuth(request, reply, tenant))) {
    return reply;
  }

  const parsed = parseBody(UpdateGovernanceSchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const strangers = await nonMembers(
    tenant.orgId,
    parsed.data.financeRecipientIds ?? [],
  );
  if (strangers.length > 0) {
    return invalidBody(
      reply,
      strangers.map((id) => ({
        path: "financeRecipientIds",
        message: `${id} is not a member of this organization`,
      })),
    );
  }

  const saved = await withAudit(
    request,
    tenant,
    (tx) => saveGovernance(tenant.orgId, parsed.data, tx),
    (row) => ({
      action: "governance.updated",
      targetType: "organization",
      targetId: tenant.orgId,
      metadata: row,
    }),
  );

  return reply.send(saved);
};
