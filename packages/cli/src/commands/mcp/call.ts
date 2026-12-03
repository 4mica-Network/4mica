import type { McpToolClient } from "@4mica/sdk";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Args, Flags } from "@oclif/core";
import {
  connectMcp,
  mcpError,
  mcpUrl,
  PAYMENT_META,
  paymentRequestIn,
} from "../../core/mcp.js";
import { parseSignedPayment } from "../../core/net.js";
import { recordPayment, sentPayments } from "../../core/outcome.js";
import {
  bodyFrom,
  headersFrom,
  offersIn,
  offersTable,
  requireSpendConsent,
  spendFlags,
} from "../../core/paying.js";
import { withSession } from "../../core/session.js";
import { networkName } from "../../core/settings.js";
import { EXIT, usageError } from "../../errors.js";
import { NetworkCommand } from "../../network-command.js";
import { waiting } from "../../ui/log.js";
import { printable } from "../../ui/output.js";

async function toolArguments(given?: string): Promise<Record<string, unknown>> {
  const text = await bodyFrom(given);
  if (text === undefined) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw usageError("the tool's arguments are not a JSON object", {
      code: "BAD_ARGUMENTS",
      suggestions: [
        `write them as one, such as '{"url":"https://example.com"}'`,
      ],
    });
  }
  return parsed as Record<string, unknown>;
}

export default class McpCall extends NetworkCommand {
  static summary = "call a tool on an MCP server, paying it if it asks";
  static description =
    "Calls a tool on an MCP server over Streamable HTTP. If the tool asks to " +
    "be paid in 4mica credit, pays it within --max and calls it again. The " +
    "tool's text goes to stdout, and what was paid to stderr. A wallet and " +
    "core are only needed when a tool asks to be paid.\n\n" +
    "Nothing asks before paying, so --max is your consent. On a testnet it " +
    "pays up to 1 USDC per call by default. On a network that may be real " +
    "funds, pass --max, or --yes to accept that default.\n\n" +
    "--dry-run shows what a tool charges without paying. It still calls the " +
    "tool once, so a tool that charges nothing does its work.\n\n" +
    "Exits 1 if the tool returns an error. Slow tools may need a longer " +
    "--request-timeout than the default 30 seconds.";
  static args = {
    url: Args.string({ description: "the MCP server's url", required: true }),
    tool: Args.string({ description: "the tool to call", required: true }),
    arguments: Args.string({
      description:
        "the tool's arguments as a JSON object: a literal, @file, or - for stdin",
    }),
  };
  static flags = {
    ...spendFlags,
    "dry-run": Flags.boolean({
      char: "n",
      summary:
        "show what the tool charges and pay nothing; the call is still made",
    }),
  };
  static examples = [
    '<%= config.bin %> <%= command.id %> https://seller.example/mcp scrape \'{"url":"https://example.com"}\'',
    "<%= config.bin %> <%= command.id %> https://seller.example/mcp crawl @args.json --dry-run",
    '<%= config.bin %> <%= command.id %> https://seller.example/mcp search \'{"query":"x402"}\' --max "0.05 USDC"',
  ];

  async run() {
    const { args, flags } = await this.parse(McpCall);
    const url = mcpUrl(args.url);
    const toolArgs = await toolArguments(args.arguments);
    const headers = headersFrom(flags.header);
    const settings = await this.settings(flags);
    requireSpendConsent(settings, flags);
    const timeout = flags["request-timeout"] * 1000;

    const mcp = await waiting(`Connecting to ${url.origin}`, () =>
      connectMcp(url, headers, this.config.version),
    );
    try {
      // Unpaid first, without core: most tools charge nothing.
      const first = await waiting(`Calling ${args.tool}`, () =>
        callTool(mcp, url, args.tool, toolArgs, flags["request-timeout"]),
      );
      const required = paymentRequestIn(first);
      const offers = required ? offersIn(required) : [];

      if (flags["dry-run"]) {
        if (!required) {
          this.note("this tool did not ask for payment and answered the call");
          return { dryRun: true, offers: [], ...this.deliver(first, null) };
        }
        this.log(offersTable(offers));
        this.note(
          offers.length === 0
            ? "the tool asks for payment, but with no 4mica payment option"
            : `the tool asks for payment: nothing was paid. You are on ${networkName(settings)}.`,
        );
        return { dryRun: true, offers };
      }
      if (!required || offers.length === 0) {
        if (required) {
          this.note(
            "the tool asks for payment, but with no 4mica payment option; nothing was paid",
          );
        }
        return this.deliver(first, null);
      }

      // shortcut: the unpaid answer is replayed so the tool runs once; drop it
      // when the SDK connects to core only once a tool asks to be paid.
      const call = { name: args.tool, arguments: toolArgs };
      return await withSession(
        settings,
        async (client) => {
          const answer = await waiting(`Paying ${args.tool}`, () =>
            client
              .callTool(replaying(mcp, first, url.href), call, { timeout })
              .catch((error: unknown) => {
                if (paymentRequestIn(error)) return error;
                throw error;
              }),
          );
          const settled = client.paymentFor(answer as object);
          const [sent] = sentPayments();
          if (settled) {
            this.note(
              `paid ${settled.amount} ${settled.asset.symbol} to ${settled.payTo}`,
            );
          } else if (sent) {
            this.warning(
              `a payment${sent.amountRaw ? ` of ${sent.amountRaw} base units` : ""}` +
                `${sent.payTo ? ` to ${sent.payTo}` : ""} was sent and not confirmed; ` +
                "the seller may still redeem it. `4mica cycles` shows what is owed.",
            );
          } else {
            this.note(
              `the tool asks to be paid on ${[...new Set(offers.map((o) => o.network))].join(", ")}, ` +
                `not on ${networkName(settings)}; nothing was paid`,
            );
          }
          const payment = settled
            ? { ...settled, settled: true }
            : sent
              ? { ...sent, settled: false }
              : null;
          return this.deliver(answer, payment);
        },
        { spend: { perPayment: flags.max, payTo: flags["pay-to"] } },
      );
    } finally {
      await mcp.close();
    }
  }

  private deliver(answer: unknown, payment: object | null) {
    // A JSON-RPC payment error: nothing was paid.
    const result: CallToolResult =
      "content" in (answer as object)
        ? (answer as CallToolResult)
        : {
            isError: true,
            content: [
              {
                type: "text",
                text: printable(String((answer as Error).message)),
              },
            ],
          };
    if (result.isError) {
      this.note("the tool answered with an error");
      this.exitStatus(EXIT.failure);
    }
    const texts = result.content.filter((part) => part.type === "text");
    for (const part of texts) this.log(printable(part.text));
    const others = result.content.length - texts.length;
    if (others > 0) {
      this.note(
        `and ${others} part${others === 1 ? "" : "s"} that ${others === 1 ? "is" : "are"} not text; --json shows ${others === 1 ? "it" : "them"}`,
      );
    }
    return {
      isError: result.isError === true,
      content: result.content,
      structuredContent: result.structuredContent ?? null,
      payment,
    };
  }
}

/** Replays `first` once, and records a payment before the call that carries it. */
function replaying(mcp: Client, first: unknown, url: string): McpToolClient {
  let replay: unknown = first;
  return {
    callTool(params, resultSchema, options) {
      if (replay !== undefined) {
        const answer = replay;
        replay = undefined;
        return answer instanceof Error
          ? Promise.reject(answer)
          : Promise.resolve(answer);
      }
      const payment = params._meta?.[PAYMENT_META];
      if (payment) recordPayment(parseSignedPayment(payment, url));
      return mcp.callTool(
        params,
        resultSchema as undefined,
        options as { timeout?: number },
      );
    },
  };
}

/** A JSON-RPC payment error comes back as the answer; any other fails the command. */
async function callTool(
  mcp: Client,
  url: URL,
  name: string,
  toolArgs: Record<string, unknown>,
  timeoutSecs: number,
): Promise<unknown> {
  try {
    return await mcp.callTool({ name, arguments: toolArgs }, undefined, {
      timeout: timeoutSecs * 1000,
    });
  } catch (error) {
    if (paymentRequestIn(error)) return error;
    throw mcpError(error, url.origin, timeoutSecs, [
      "`4mica mcp tools <url>` lists the tools and arguments",
    ]);
  }
}
