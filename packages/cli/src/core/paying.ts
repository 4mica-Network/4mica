import { Flags } from "@oclif/core";
import { usageError } from "../errors.js";
import { address } from "../flags.js";
import { printable, table } from "../ui/output.js";
import { readInput } from "./input.js";
import { isKnownSafe, networkName, type Settings } from "./settings.js";

export const spendFlags = {
  header: Flags.string({
    char: "H",
    helpValue: '<"name: value">',
    multiple: true,
    multipleNonGreedy: true,
    summary: "a request header; repeat for more",
  }),
  max: Flags.string({
    helpValue: '<"amount asset">',
    multiple: true,
    multipleNonGreedy: true,
    summary:
      'most to pay for the request, such as "0.50 USDC"; repeat per asset',
  }),
  "pay-to": address({
    multiple: true,
    multipleNonGreedy: true,
    summary: "only pay this address; repeat for more",
  }),
  yes: Flags.boolean({
    char: "y",
    summary:
      "on a network that may be real funds, pay up to 1 USDC without --max",
  }),
};

/** Nothing asks before paying, so where it may be real funds `--max` or `--yes` is the consent. */
export function requireSpendConsent(
  settings: Settings,
  flags: { max?: string[]; yes?: boolean; "dry-run"?: boolean },
): void {
  if (flags["dry-run"] || isKnownSafe(settings) || flags.max || flags.yes) {
    return;
  }
  throw usageError(
    `${networkName(settings)} may be real funds: say how much this may pay`,
    {
      code: "MAX_REQUIRED",
      suggestions: [
        'pass --max, such as --max "0.50 USDC"',
        "or --yes to allow up to 1 USDC per payment",
        "or look first, paying nothing: --dry-run",
      ],
    },
  );
}

export function headersFrom(lines: string[] = []): Headers {
  const headers = new Headers();
  for (const line of lines) {
    const at = line.indexOf(":");
    if (at < 1) {
      throw usageError(`"${line}" is not a header`, {
        code: "BAD_HEADER",
        suggestions: ['write it as "name: value"'],
      });
    }
    try {
      headers.append(line.slice(0, at).trim(), line.slice(at + 1).trim());
    } catch {
      throw usageError(`"${line}" is not a header http allows`, {
        code: "BAD_HEADER",
      });
    }
  }
  return headers;
}

/** curl's forms: a literal, `@file`, or `@-` (also plain `-`) for stdin. */
export async function bodyFrom(data?: string): Promise<string | undefined> {
  if (data === undefined) return undefined;
  if (data === "-") return readInput("-");
  return data.startsWith("@") ? readInput(data.slice(1)) : data;
}

export interface Offer {
  network: string;
  asset: string;
  amountRaw: string;
  payTo: string;
}

// shortcut: mirrors the SDK's x402 and MPP parsing without loading the SDK; an
// offer it lists but the SDK rejects is harmless, as the SDK parses again
// before paying.
export function offersIn(required: unknown): Offer[] {
  const { accepts, challenges } = (required ?? {}) as {
    accepts?: unknown;
    challenges?: unknown;
  };
  const x402 = (Array.isArray(accepts) ? accepts : [])
    .filter((entry) => entry?.scheme === "4mica-credit")
    .map((entry) => ({
      network: printable(String(entry.network)),
      asset: printable(String(entry.asset)),
      amountRaw: printable(String(entry.amount ?? entry.maxAmountRequired)),
      payTo: printable(String(entry.payTo)),
    }));
  const mpp = (Array.isArray(challenges) ? challenges : [])
    .filter(
      (challenge) =>
        (challenge?.method === "clearing" || challenge?.method === "credit") &&
        challenge.intent === "charge" &&
        typeof challenge.request === "object" &&
        challenge.request !== null,
    )
    .map(({ request }) => ({
      network: printable(`eip155:${request.methodDetails?.chainId}`),
      asset: printable(String(request.currency)),
      amountRaw: printable(String(request.amount)),
      payTo: printable(String(request.recipient)),
    }));
  return [...x402, ...mpp];
}

export const offersTable = (offers: Offer[]): string =>
  table(
    ["NETWORK", "ASSET", "BASE UNITS", "PAY TO"],
    offers.map((o) => [o.network, o.asset, o.amountRaw, o.payTo]),
  );
