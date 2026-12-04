import { requireApiKeyScope } from "@auth/api-key";
import { MAX_OFFSET } from "@controllers/schema-primitives";
import {
  invalidBody,
  notFound,
  parseBody,
  requireScope,
} from "@controllers/shared";
import { appLogger } from "@logger/index";
import { optionalAmountText } from "@utils/amount";
import { priceFor } from "@utils/customer-pricing";
import {
  isUniqueViolation,
  uniqueViolationTargets,
} from "@utils/prisma-errors";
import type { FastifyReply, RouteHandler } from "fastify";
import {
  addIdentity,
  batchSoftDeleteCustomers,
  createCoupon,
  createCustomer,
  creditBalance,
  customerActivity,
  customerBreakdown,
  customerOverview,
  deleteCoupon,
  findCouponByCode,
  getCustomer,
  grantCredit,
  listCoupons,
  listCreditEntries,
  listCustomers,
  ownsCustomer,
  quotaRemainingFor,
  removeIdentity,
  resetCustomerUsage,
  resolveCustomerForPayer,
  setCustomerPolicy,
  setCustomerStatus,
  softDeleteCustomer,
  spendLimitUsageFor,
  updateCoupon,
  updateCustomer,
  updateIdentity,
  zeroCredit,
} from "./repository";
import {
  BatchDeleteCustomersSchema,
  CreateCustomerCouponSchema,
  CreateCustomerSchema,
  CustomerActivityQuerySchema,
  CustomerIdentitySchema,
  GrantCustomerCreditSchema,
  ListCustomersQuerySchema,
  ResolveCustomerSchema,
  SetCustomerPolicySchema,
  SetCustomerStatusSchema,
  UpdateCustomerCouponSchema,
  UpdateCustomerIdentitySchema,
  UpdateCustomerSchema,
} from "./schema";

const identityTaken = (reply: FastifyReply, error: unknown) => {
  const targets = uniqueViolationTargets(error);
  const onValue = targets.some((target) => target.includes("value"));

  return reply.code(409).send({
    error: "identity_taken",
    message: "Another customer in this account already holds that identity.",
    issues: [
      {
        path: onValue ? "value" : "address",
        message: "is already mapped to one of your customers",
      },
    ],
  });
};

export const listCustomersHandler: RouteHandler = async (request, reply) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(ListCustomersQuerySchema, request.query);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  if ((parsed.data.page - 1) * parsed.data.limit > MAX_OFFSET) {
    return invalidBody(reply, [
      { path: "page", message: "is beyond the last page" },
    ]);
  }

  return reply.send(await listCustomers(scope, parsed.data));
};

export const getCustomerHandler: RouteHandler = async (request, reply) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const { id } = request.params as { id: string };
  const customer = await getCustomer(scope, id);

  return customer ? reply.send(customer) : notFound(reply, "customer");
};

export const createCustomerHandler: RouteHandler = async (request, reply) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(CreateCustomerSchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  try {
    const customer = await createCustomer(scope, parsed.data);

    appLogger.info("Customer created", {
      scope,
      customerId: customer.id,
      identities: customer.identities.length,
    });

    return reply.code(201).send(customer);
  } catch (error) {
    if (isUniqueViolation(error)) {
      return identityTaken(reply, error);
    }
    appLogger.error("Customer create failed", { error, userId: scope.ownerId });
    throw error;
  }
};

export const updateCustomerHandler: RouteHandler = async (request, reply) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(UpdateCustomerSchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const { id } = request.params as { id: string };
  const updated = await updateCustomer(scope, id, parsed.data);

  return updated ? reply.send(updated) : notFound(reply, "customer");
};

export const setCustomerStatusHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(SetCustomerStatusSchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const { id } = request.params as { id: string };
  const updated = await setCustomerStatus(scope, id, parsed.data);

  if (!updated) {
    return notFound(reply, "customer");
  }

  appLogger.info("Customer status changed", {
    scope,
    customerId: id,
    status: parsed.data.status,
  });

  return reply.send(updated);
};

export const setCustomerPolicyHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(SetCustomerPolicySchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const { id } = request.params as { id: string };
  const updated = await setCustomerPolicy(scope, id, parsed.data);

  if (!updated) {
    return notFound(reply, "customer");
  }

  appLogger.info("Customer policy changed", {
    userId: scope.ownerId,
    customerId: id,
  });

  return reply.send(updated);
};

export const resetCustomerUsageHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const { id } = request.params as { id: string };
  const updated = await resetCustomerUsage(scope, id);

  if (!updated) {
    return notFound(reply, "customer");
  }

  appLogger.info("Customer usage reset", {
    userId: scope.ownerId,
    customerId: id,
  });

  return reply.send(updated);
};

export const deleteCustomerHandler: RouteHandler = async (request, reply) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const { id } = request.params as { id: string };
  const deleted = await softDeleteCustomer(scope, id);

  if (deleted) {
    appLogger.info("Customer removed", {
      userId: scope.ownerId,
      customerId: id,
    });
    return reply.code(204).send();
  }

  return notFound(reply, "customer");
};

export const batchDeleteCustomersHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(BatchDeleteCustomersSchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const result = await batchSoftDeleteCustomers(scope, parsed.data.ids);
  appLogger.info("Customers removed", {
    scope,
    count: result.deleted.length,
  });

  return reply.send(result);
};

export const addCustomerIdentityHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(CustomerIdentitySchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const { id } = request.params as { id: string };
  if (!(await ownsCustomer(scope, id))) {
    return notFound(reply, "customer");
  }

  try {
    const customer = await addIdentity(scope, id, parsed.data);
    if (!customer) {
      return notFound(reply, "customer");
    }

    appLogger.info("Customer identity added", {
      scope,
      customerId: id,
      type: parsed.data.type,
    });

    return reply.code(201).send(customer);
  } catch (error) {
    if (isUniqueViolation(error)) {
      return identityTaken(reply, error);
    }
    appLogger.error("Customer identity add failed", {
      error,
      userId: scope.ownerId,
    });
    throw error;
  }
};

export const updateCustomerIdentityHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(UpdateCustomerIdentitySchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const { id } = request.params as { id: string };
  const { identityId } = request.params as { identityId: string };

  const updated = await updateIdentity(scope, id, identityId, parsed.data);

  return updated ? reply.send(updated) : notFound(reply, "identity");
};

export const removeCustomerIdentityHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const { id } = request.params as { id: string };
  const { identityId } = request.params as { identityId: string };

  const removed = await removeIdentity(scope, id, identityId);

  if (removed) {
    appLogger.info("Customer identity removed", {
      scope,
      customerId: id,
      identityId,
    });
    return reply.code(204).send();
  }

  return notFound(reply, "identity");
};

export const listCustomerCreditHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const { id } = request.params as { id: string };
  if (!(await ownsCustomer(scope, id))) {
    return notFound(reply, "customer");
  }

  const [balance, entries] = await Promise.all([
    creditBalance(scope, id),
    listCreditEntries(scope, id),
  ]);

  return reply.send({ balance, items: entries });
};

export const grantCustomerCreditHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(GrantCustomerCreditSchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const { id } = request.params as { id: string };
  if (!(await ownsCustomer(scope, id))) {
    return notFound(reply, "customer");
  }

  const entry = await grantCredit(scope, id, parsed.data);
  if (!entry) {
    const message = "would take the credit balance below zero";
    return reply.code(409).send({
      error: "insufficient_credit",
      message: `This adjustment ${message}.`,
      issues: [{ path: "amount", message }],
    });
  }

  const balance = await creditBalance(scope, id);

  appLogger.info("Customer credit granted", {
    scope,
    customerId: id,
    kind: entry.kind,
    amount: entry.amount,
  });

  return reply.code(201).send({ balance, entry });
};

export const zeroCustomerCreditHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const { id } = request.params as { id: string };
  if (!(await ownsCustomer(scope, id))) {
    return notFound(reply, "customer");
  }

  const balance = await zeroCredit(scope, id, "reset");
  const entries = await listCreditEntries(scope, id);

  appLogger.info("Customer credit zeroed", {
    userId: scope.ownerId,
    customerId: id,
  });

  return reply.send({ balance, items: entries });
};

const couponTaken = (reply: FastifyReply) =>
  reply.code(409).send({
    error: "coupon_code_taken",
    message: "You already have a coupon with that code.",
    issues: [{ path: "code", message: "is already in use on this account" }],
  });

export const listCustomerCouponsHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const { id } = request.params as { id: string };
  if (!(await ownsCustomer(scope, id))) {
    return notFound(reply, "customer");
  }

  return reply.send({ items: await listCoupons(scope, id) });
};

export const createCustomerCouponHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(CreateCustomerCouponSchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const { id } = request.params as { id: string };
  if (!(await ownsCustomer(scope, id))) {
    return notFound(reply, "customer");
  }

  try {
    const coupon = await createCoupon(scope, id, parsed.data);

    appLogger.info("Customer coupon created", {
      scope,
      customerId: id,
      code: coupon.code,
    });

    return reply.code(201).send(coupon);
  } catch (error) {
    if (isUniqueViolation(error)) {
      return couponTaken(reply);
    }
    appLogger.error("Customer coupon create failed", {
      error,
      userId: scope.ownerId,
    });
    throw error;
  }
};

export const updateCustomerCouponHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(UpdateCustomerCouponSchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const { id } = request.params as { id: string };
  const { couponId } = request.params as { couponId: string };

  const coupon = await updateCoupon(scope, id, couponId, parsed.data);

  return coupon ? reply.send(coupon) : notFound(reply, "coupon");
};

export const deleteCustomerCouponHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const { id } = request.params as { id: string };
  const { couponId } = request.params as { couponId: string };

  const removed = await deleteCoupon(scope, id, couponId);

  if (removed) {
    appLogger.info("Customer coupon removed", {
      scope,
      customerId: id,
      couponId,
    });
    return reply.code(204).send();
  }

  return notFound(reply, "coupon");
};

export const resolveCustomerHandler: RouteHandler = async (request, reply) => {
  const scope = requireApiKeyScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(ResolveCustomerSchema, request.body);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  const { payerAddress, network, amount, couponCode } = parsed.data;
  const resolved = await resolveCustomerForPayer(scope, network, payerAddress);

  if (!resolved) {
    return reply.send({
      customerId: null,
      allowed: true,
      deniedReason: null,
      needsApproval: false,
      gross: amount,
      quotaApplied: "0",
      couponApplied: "0",
      discountApplied: "0",
      creditApplied: "0",
      payable: amount,
      couponSkippedReason: couponCode ? "unknown" : null,
    });
  }

  const { customer, identityBlocked } = resolved;

  const [quotaRemaining, credit, coupon, spent] = await Promise.all([
    quotaRemainingFor(scope, customer),
    creditBalance(scope, customer.id),
    couponCode
      ? findCouponByCode(scope, customer.id, couponCode)
      : Promise.resolve(null),
    spendLimitUsageFor(scope, customer),
  ]);

  const result = priceFor({
    amount,
    status: customer.status,
    suspendedUntil: customer.suspendedUntil,
    identityBlocked,
    minPaymentAmount: optionalAmountText(customer.minPaymentAmount),
    freeQuotaUnit: customer.freeQuotaUnit,
    quotaRemaining,
    coupon: coupon
      ? {
          code: coupon.code,
          kind: coupon.kind,
          value: coupon.value,
          unusableReason: coupon.unusableReason,
        }
      : null,
    couponRequested: couponCode ?? null,
    discountPercent: optionalAmountText(customer.discountPercent),
    discountFixed: optionalAmountText(customer.discountFixed),
    creditBalance: credit.total,
    approvalThreshold: optionalAmountText(customer.approvalThreshold),
    dailyLimit: optionalAmountText(customer.dailyLimit),
    dailySpent: spent.dailySpent,
    monthlyLimit: optionalAmountText(customer.monthlyLimit),
    monthlySpent: spent.monthlySpent,
  });

  return reply.send({ customerId: customer.id, ...result });
};

export const customerOverviewHandler: RouteHandler = async (request, reply) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const { id } = request.params as { id: string };
  if (!(await ownsCustomer(scope, id))) {
    return notFound(reply, "customer");
  }

  return reply.send(await customerOverview(scope, id));
};

export const customerActivityHandler: RouteHandler = async (request, reply) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const parsed = parseBody(CustomerActivityQuerySchema, request.query);
  if (!parsed.success) {
    return invalidBody(reply, parsed.issues);
  }

  if ((parsed.data.page - 1) * parsed.data.limit > MAX_OFFSET) {
    return invalidBody(reply, [
      { path: "page", message: "is beyond the last page" },
    ]);
  }

  const { id } = request.params as { id: string };
  if (!(await ownsCustomer(scope, id))) {
    return notFound(reply, "customer");
  }

  return reply.send(await customerActivity(scope, id, parsed.data));
};

export const customerBreakdownHandler: RouteHandler = async (
  request,
  reply,
) => {
  const scope = requireScope(request, reply);
  if (!scope) {
    return reply;
  }

  const { id } = request.params as { id: string };
  if (!(await ownsCustomer(scope, id))) {
    return notFound(reply, "customer");
  }

  return reply.send({ items: await customerBreakdown(scope, id) });
};
