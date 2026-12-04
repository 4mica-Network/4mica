import { isValidSlug, SLUG_MESSAGE } from "@4mica/rules";
import * as v from "valibot";

const slug = v.pipe(v.string(), v.check(isValidSlug, SLUG_MESSAGE));

export const TunnelFieldSchema = v.picklist(["ENDPOINT", "X402_ENDPOINT"]);

export const CreateTunnelSchema = v.pipe(
  v.object({
    agent: v.optional(slug),
    api: v.optional(slug),
    field: v.optional(TunnelFieldSchema, "ENDPOINT"),
  }),
  v.check(
    (input) => (input.agent === undefined) !== (input.api === undefined),
    "name exactly one of agent or api",
  ),
);

export type CreateTunnelInput = v.InferOutput<typeof CreateTunnelSchema>;

export const ActivateTunnelSchema = v.object({
  probeToken: v.pipe(v.string(), v.minLength(16), v.maxLength(128)),
});
