import * as v from "valibot";

export const MAX_FINANCE_RECIPIENTS = 50;

const uniqueArray = <T>(values: T[]): T[] => [...new Set(values)];

export const UpdateGovernanceSchema = v.object({
  financeRecipientIds: v.optional(
    v.pipe(
      v.array(v.pipe(v.string(), v.uuid())),
      v.maxLength(MAX_FINANCE_RECIPIENTS),
      v.transform((values) =>
        uniqueArray(values.map((id) => id.toLowerCase())),
      ),
    ),
  ),
  auditRetentionDays: v.optional(
    v.nullable(
      v.pipe(v.number(), v.integer(), v.minValue(30), v.maxValue(3650)),
    ),
  ),
});

export type UpdateGovernanceInput = v.InferOutput<
  typeof UpdateGovernanceSchema
>;
