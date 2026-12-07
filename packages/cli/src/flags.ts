import { Args, Flags } from "@oclif/core";
import { usageError } from "./errors.js";

export const asset = Flags.string({
  char: "a",
  helpValue: "<symbol|address>",
  summary:
    "token symbol, ETH, or a token address; FOURMICA_ASSET does the same",
});

export const env = Flags.string({
  helpGroup: "GLOBAL",
  helpValue: "<sandbox|production>",
  summary:
    "the environment to act in; `4mica env use` sets the default, production otherwise",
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

const CYCLE_BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const LIST_CYCLES =
  "`4mica cycles positions` lists the closed cycles to settle";

async function cycleText(value: string): Promise<string | undefined> {
  const { isCycleIdText } = await import("@4mica/sdk");
  const text = value.toLowerCase();
  return isCycleIdText(text) ? text : undefined;
}

function notACycleId(value: string) {
  return usageError(`"${value}" is not a cycle id`, {
    code: "BAD_CYCLE_ID",
    suggestions: ["a cycle id looks like 0x…:1767225600", LIST_CYCLES],
  });
}

/**
 * A cycle as `4mica cycles` names it, `<asset address>:<start>`, or the
 * 32-byte id a CHECKPOINT_REQUIRED refusal carries.
 */
export const onchainCycle = Flags.custom<string>({
  helpValue: "<id>",
  parse: async (value) => {
    if (CYCLE_BYTES32.test(value)) return value.toLowerCase();
    const text = await cycleText(value);
    if (text === undefined) throw notACycleId(value);
    const { cycleIdFromText } = await import("@4mica/sdk");
    return cycleIdFromText(text);
  },
});

async function requireCycleText(value: string): Promise<string> {
  const text = await cycleText(value);
  if (text !== undefined) return text;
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
  throw notACycleId(value);
}

export const cycleArg = Args.custom<string>({
  description: "the cycle, as `4mica cycles positions` names it (0x…:<start>)",
  parse: async (value) => requireCycleText(value),
})({ required: true });
