import { Args, Flags } from "@oclif/core";
import { usageError } from "./errors.js";

export const asset = Flags.string({
  char: "a",
  helpValue: "<symbol|address>",
  summary:
    "token symbol, ETH, or a token address; FOURMICA_ASSET does the same",
});

export const dryRun = Flags.boolean({
  char: "n",
  summary: "check that it would work and show it, without sending anything",
});

export const yes = Flags.boolean({
  char: "y",
  summary: "send without asking for confirmation",
});

export const gas = Flags.custom<"auto" | "self">({
  default: "auto",
  options: ["auto", "self"],
  summary: "auto uses a sponsored transaction when one is available",
})();

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Checked here, before anything connects: a typo is not a network error. */
export function requireAddress(value: string, what: string): string {
  if (ADDRESS.test(value)) return value;
  throw usageError(`${what} "${value}" is not an address`, {
    code: "BAD_ADDRESS",
    suggestions: ["an address is 0x followed by 40 hex digits"],
  });
}

export const address = Flags.custom<string>({
  helpValue: "<address>",
  parse: async (value) => requireAddress(value, "the address"),
});

const CYCLE_TEXT = /^0x[0-9a-fA-F]{1,64}:\d+$/;
const CYCLE_BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const LIST_CYCLES =
  "`4mica cycles positions` lists the closed cycles to settle";

/**
 * A cycle as `4mica cycles positions` names it, `<asset address>:<start>`,
 * or the 32-byte on-chain id a CHECKPOINT_REQUIRED refusal carries. In
 * lowercase, as core writes both.
 */
function requireCycleId(value: string): string {
  if (CYCLE_TEXT.test(value) || CYCLE_BYTES32.test(value)) {
    return value.toLowerCase();
  }
  throw usageError(`"${value}" is not a cycle id`, {
    code: "BAD_CYCLE_ID",
    suggestions: ["a cycle id looks like 0x…:1767225600", LIST_CYCLES],
  });
}

/**
 * `--cycle` for the reads core takes the on-chain id for: either form in,
 * the 32-byte id out.
 */
export const onchainCycle = Flags.custom<string>({
  helpValue: "<id>",
  parse: async (value) => {
    const id = requireCycleId(value);
    if (CYCLE_BYTES32.test(id)) return id;
    const { cycleIdFromText } = await import("@4mica/sdk");
    return cycleIdFromText(id);
  },
});

/** Core finds a cycle to pay or claim by its text id only. */
function requireCycleText(value: string): string {
  if (CYCLE_TEXT.test(value)) return value.toLowerCase();
  if (CYCLE_BYTES32.test(value)) {
    throw usageError(
      `"${value}" is a cycle's on-chain id; this takes its text id`,
      {
        code: "BAD_CYCLE_ID",
        suggestions: [
          "the text id looks like 0x…:1767225600",
          `${LIST_CYCLES}, by that id`,
        ],
      },
    );
  }
  return requireCycleId(value);
}

export const cycleArg = Args.custom<string>({
  description: "the cycle, as `4mica cycles positions` names it (0x…:<start>)",
  parse: async (value) => requireCycleText(value),
})({ required: true });
