import {
  address,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  PaymentNetworkSchema,
  positiveDecimalAmount,
  positiveInt,
  singleLine,
} from "@controllers/schema-primitives";
import * as v from "valibot";

export const SpendingPolicyScopeSchema = v.picklist(["ORGANIZATION", "AGENT"]);

const uuid = v.pipe(v.string(), v.trim(), v.uuid("must be a UUID"));

const name = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, "a name is required"),
  v.maxLength(120),
  singleLine,
);

const limit = v.optional(v.nullable(positiveDecimalAmount));

const fields = {
  name,
  network: v.optional(PaymentNetworkSchema),
  assetAddress: v.optional(v.nullable(address)),
  dailyLimit: limit,
  monthlyLimit: limit,
  alertThresholds: v.optional(
    v.pipe(
      v.array(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100))),
      v.maxLength(5),
      v.transform((values) => [...new Set(values)].sort((a, b) => a - b)),
    ),
  ),
  enabled: v.optional(v.boolean()),
};

export const CreateSpendingPolicySchema = v.object({
  ...fields,
  network: PaymentNetworkSchema,
  scope: SpendingPolicyScopeSchema,
  agentId: v.optional(v.nullable(uuid)),
});

export type CreateSpendingPolicyInput = v.InferOutput<
  typeof CreateSpendingPolicySchema
>;

export const UpdateSpendingPolicySchema = v.pipe(
  v.object({ ...fields, name: v.optional(name) }),
  v.check(
    (value) => Object.values(value).some((entry) => entry !== undefined),
    "nothing to update",
  ),
);

export type UpdateSpendingPolicyInput = v.InferOutput<
  typeof UpdateSpendingPolicySchema
>;

export const ListSpendingPoliciesQuerySchema = v.object({
  scope: v.optional(SpendingPolicyScopeSchema),
  page: positiveInt(1, Number.MAX_SAFE_INTEGER),
  limit: positiveInt(DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
});

export const limitIssues = (shape: {
  dailyLimit: string | null;
  monthlyLimit: string | null;
}) =>
  shape.dailyLimit === null && shape.monthlyLimit === null
    ? [
        {
          path: "dailyLimit",
          message: "set a daily or a monthly limit",
        },
      ]
    : [];
