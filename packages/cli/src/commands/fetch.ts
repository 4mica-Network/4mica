import { isUtf8 } from "node:buffer";
import { once } from "node:events";
import { constants } from "node:fs";
import {
  access,
  type FileHandle,
  open,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable, type Writable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { Args, Flags, type Interfaces } from "@oclif/core";
import {
  argumentList,
  callUnpaid,
  connectMcp,
  mcpError,
  mcpUrl,
  paymentRequestIn,
  replaying,
  toolArguments,
} from "../core/mcp.js";
import { sentPayments } from "../core/outcome.js";
import {
  bodyFrom,
  headersFrom,
  offersIn,
  offersTable,
  requireSpendConsent,
  spendFlags,
} from "../core/paying.js";
import { addSignIn, withSession } from "../core/session.js";
import { networkName } from "../core/settings.js";
import { EXIT, usageError } from "../errors.js";
import { NetworkCommand } from "../network-command.js";
import { waiting } from "../ui/log.js";
import { printable, table } from "../ui/output.js";

async function mppOffersIn(response: Response) {
  const header = response.headers.get("WWW-Authenticate");
  if (!header || !/(^|,)\s*Payment\s/i.test(header)) return [];
  const { parseChallenges } = await import("@4mica/sdk");
  return offersIn({ challenges: parseChallenges(header) });
}

async function x402OffersIn(response: Response) {
  const header = response.headers.get("PAYMENT-REQUIRED");
  try {
    return offersIn(
      JSON.parse(
        header
          ? Buffer.from(header.trim(), "base64").toString("utf8")
          : await response.text(),
      ),
    );
  } catch {
    return [];
  }
}

function guaranteeIn(value: unknown) {
  if (typeof value !== "object" || value === null) return undefined;
  const { receipt, signature } = value as Record<string, unknown>;
  if (typeof receipt !== "string" || typeof signature !== "string") {
    return undefined;
  }
  return { receipt: printable(receipt), signature: printable(signature) };
}

async function mppReceiptIn(response: Response) {
  const header = response.headers.get("Payment-Receipt");
  if (!header) return undefined;
  const { parseReceipt } = await import("@4mica/sdk");
  try {
    const parsed = parseReceipt(header);
    const { method, reference, status, timestamp } = parsed;
    const guarantee = guaranteeIn(parsed.guarantee);
    return {
      method: printable(String(method)),
      reference: printable(String(reference)),
      status: printable(String(status)),
      timestamp: printable(String(timestamp)),
      ...(guarantee ? { guarantee } : {}),
    };
  } catch {
    return undefined;
  }
}

async function offersInResponse(response: Response) {
  return [...(await x402OffersIn(response)), ...(await mppOffersIn(response))];
}

/**
 * Where the body goes, proven before anything is sent: a paid answer must
 * not be lost to a typo in a path. `-` and no `--output` mean stdout.
 */
async function outputTarget(output?: string): Promise<string | undefined> {
  if (output === undefined || output === "-") return undefined;
  const path = resolve(output);
  const existing = await stat(path).catch(() => undefined);
  if (existing?.isDirectory()) {
    throw usageError(`--output ${output} is a directory`, {
      code: "OUTPUT_NOT_WRITABLE",
      suggestions: ["name a file in it"],
    });
  }
  try {
    await access(existing ? path : dirname(path), constants.W_OK);
  } catch {
    throw usageError(
      existing
        ? `--output ${output} cannot be written`
        : `--output ${output}: the directory ${dirname(path)} does not exist or cannot be written`,
      { code: "OUTPUT_NOT_WRITABLE" },
    );
  }
  return output;
}

type FetchFlags = Interfaces.InferredFlags<
  (typeof Fetch)["flags"] & (typeof Fetch)["baseFlags"]
>;

export default class Fetch extends NetworkCommand {
  static summary =
    "request a url or call an MCP tool, paying it if it asks for payment";
  static description =
    "Makes an HTTP request. If the answer is 402 with a 4mica payment " +
    "request, signs a payment within --max and repeats the request once. " +
    "The response body goes to stdout and what was paid to stderr. Core is " +
    "only contacted, and a wallet only needed, when the url asks to be paid.\n\n" +
    "It does not ask before paying: --max is the consent. On a testnet it " +
    "defaults to 1 USDC per payment. Anywhere that may be real funds " +
    "(a mainnet, or a core given by url) --max is required, or --yes to " +
    "accept that default.\n\n" +
    "--dry-run shows what a url charges and pays nothing. It still sends " +
    "the request, once and unpaid: that is how a url says what it charges. " +
    "A url that charges nothing answers it for real, and that answer is " +
    "printed.\n\n" +
    "--sign-in sends x402's SIGN-IN-WITH-X header: a signed message that " +
    "shows the url this wallet's address. It is not a payment, but it needs " +
    "a wallet even when the url charges nothing.\n\n" +
    "Exits 1 when the final answer is an HTTP error. A payment that was sent " +
    "for an answer that then failed is still reported, under payment, with " +
    "settled: false: the seller holds it and may redeem it.\n\n" +
    "With --mcp the url is an MCP server, spoken to over Streamable HTTP. " +
    "Without a tool, its tools are listed with their arguments (optional " +
    "ones end in ?). With one, the tool is called with -d as its arguments " +
    "and paid the same way; its text goes to stdout. A server names a " +
    "tool's price only when it is called, so --dry-run is the way to see it.";
  static args = {
    url: Args.string({ description: "the url to request", required: true }),
    tool: Args.string({
      description:
        "with --mcp, the tool to call; without it, the server's tools are listed",
    }),
  };
  static flags = {
    ...spendFlags,
    mcp: Flags.boolean({
      summary: "the url is an MCP server: list its tools, or call <tool>",
    }),
    method: Flags.string({
      char: "X",
      helpValue: "<method>",
      summary: "http method; POST when --data is given, else GET",
    }),
    data: Flags.string({
      char: "d",
      helpValue: "<data|@file|->",
      summary:
        "request body, or with --mcp the tool's arguments as a JSON object: a literal, @file, or - for stdin",
    }),
    "sign-in": Flags.boolean({
      exclusive: ["mcp"],
      summary: "tell the url which wallet is calling, with a signed message",
    }),
    output: Flags.string({
      char: "o",
      helpValue: "<file>",
      summary:
        "write the response body, or a tool's text, to a file instead of stdout; - is stdout",
    }),
    // Not the shared flag: this dry run cannot promise that nothing is sent.
    "dry-run": Flags.boolean({
      char: "n",
      summary:
        "show what the url charges and pay nothing; the request is still sent",
    }),
  };
  static examples = [
    "<%= config.bin %> <%= command.id %> https://api.example.com/report",
    "<%= config.bin %> <%= command.id %> https://api.example.com/report --dry-run",
    '<%= config.bin %> <%= command.id %> https://api.example.com/run -d @body.json -H "content-type: application/json" --max "0.50 USDC"',
    "<%= config.bin %> <%= command.id %> --mcp https://seller.example/mcp",
    '<%= config.bin %> <%= command.id %> --mcp https://seller.example/mcp scrape -d \'{"url":"https://example.com"}\' --max "0.05 USDC"',
  ];

  async run() {
    const { args, flags } = await this.parse(Fetch);
    if (flags.mcp) {
      return args.tool === undefined
        ? this.listTools(args.url, flags)
        : this.callTool(args.url, args.tool, flags);
    }
    if (args.tool !== undefined) {
      throw usageError(`unexpected argument "${args.tool}"`, {
        code: "UNEXPECTED_ARGUMENT",
        suggestions: [
          "to call a tool on an MCP server, add --mcp: `4mica fetch --mcp <url> <tool>`",
        ],
      });
    }
    if (
      !URL.canParse(args.url) ||
      !/^https?:$/.test(new URL(args.url).protocol)
    ) {
      throw usageError(`"${args.url}" is not an http(s) url`, {
        code: "BAD_URL",
      });
    }
    const output = await outputTarget(flags.output);
    const settings = await this.settings(flags);
    requireSpendConsent(settings, flags);
    const body = await bodyFrom(flags.data);
    const method = (
      flags.method ?? (body === undefined ? "GET" : "POST")
    ).toUpperCase();
    if (body !== undefined && (method === "GET" || method === "HEAD")) {
      throw usageError(`a ${method} request cannot carry --data`, {
        code: "BODY_NOT_ALLOWED",
        suggestions: ["drop --data, or send it with -X POST"],
      });
    }
    const headers = headersFrom(flags.header);
    const send = flags["sign-in"]
      ? await addSignIn(settings, headers, args.url)
      : fetch;
    const init: RequestInit = { method, headers, body };

    if (flags["dry-run"] && method !== "GET" && method !== "HEAD") {
      this.warning(
        `--dry-run still sends this ${method} once, unpaid: a url that charges nothing carries it out`,
      );
    }
    // Unpaid first, without core: most urls charge nothing, and those need
    // no wallet and no sign-in.
    const first = await waiting(`Requesting ${args.url}`, () =>
      send(args.url, init),
    );
    const offers =
      first.status === 402 ? await offersInResponse(first.clone()) : [];

    if (flags["dry-run"]) {
      if (first.status !== 402) {
        // Not a price: the url carried the request out. Its answer is shown
        // as it would be without --dry-run, not thrown away.
        const status = first.status < 400 ? `HTTP ${first.status}: ` : "";
        this.note(
          `${status}this url did not ask for payment and answered the request itself`,
        );
        return {
          dryRun: true,
          offers: [],
          ...(await this.deliver(first, output)),
        };
      }
      this.log(offersTable(offers));
      this.note(
        offers.length === 0
          ? "HTTP 402, but with no 4mica payment option"
          : `HTTP 402: nothing was paid. You are on ${networkName(settings)}.`,
      );
      return { dryRun: true, status: first.status, offers };
    }

    if (offers.length === 0) {
      if (first.status === 402) {
        this.note(
          "HTTP 402, but with no 4mica payment option; nothing was paid",
        );
      }
      return { ...(await this.deliver(first, output)), payment: null };
    }

    // The SDK sends the request itself and pays what it answers. It is
    // handed the 402 already in hand, so the request is not sent twice.
    //
    // shortcut: the SDK's `fetch` cannot be given a 402 that was already
    // received, so its `fetch` option is passed one that answers the first
    // call with it. An SDK that connects to core only when a url asks to be
    // paid would let it send the request itself, from the start.
    let replay: Response | undefined = first;
    const replaying: typeof fetch = async (input, requestInit) => {
      const answer = replay;
      replay = undefined;
      return answer ?? send(input, requestInit);
    };
    return withSession(
      settings,
      async (client) => {
        const response = await waiting(`Paying ${args.url}`, () =>
          client.fetch(args.url, init),
        );
        const settled = client.paymentFor(response);
        const [sent] = sentPayments();
        if (settled) {
          this.note(
            `paid ${settled.amount} ${settled.asset.symbol} to ${settled.payTo}`,
          );
        } else if (sent) {
          // Signed and handed over, but the seller did not confirm taking
          // it: it holds the payment, and may still redeem it.
          this.warning(
            `a payment${sent.amountRaw ? ` of ${sent.amountRaw} base units` : ""}` +
              `${sent.payTo ? ` to ${sent.payTo}` : ""} was sent and not confirmed; ` +
              "the seller may still redeem it. `4mica cycles` shows what is owed.",
          );
        }
        const receipt =
          settled?.protocol === "mpp"
            ? await mppReceiptIn(response)
            : undefined;
        const payment = settled
          ? { ...settled, settled: true, ...(receipt ? { receipt } : {}) }
          : sent
            ? { ...sent, settled: false }
            : null;
        return { ...(await this.deliver(response, output)), payment };
      },
      {
        spend: { perPayment: flags.max, payTo: flags["pay-to"] },
        fetch: replaying,
      },
    );
  }

  private async listTools(given: string, flags: FetchFlags) {
    const used = [
      flags.data !== undefined && "-d",
      flags.output !== undefined && "-o",
      flags["dry-run"] && "--dry-run",
      flags.method !== undefined && "-X",
    ].filter(Boolean);
    if (used.length > 0) {
      throw usageError(`${used.join(", ")} need a tool to call`, {
        code: "TOOL_REQUIRED",
        suggestions: ["name one: `4mica fetch --mcp <url> <tool>`"],
      });
    }
    const url = mcpUrl(given);
    const headers = headersFrom(flags.header);
    // For the request timeout and proxy.
    await this.settings(flags);
    const timeout = flags["request-timeout"] * 1000;

    const mcp = await waiting(`Connecting to ${url.origin}`, () =>
      connectMcp(url, headers, this.config.version),
    );
    try {
      const { tools } = await mcp
        .listTools(undefined, { timeout })
        .catch((error: unknown) => {
          throw mcpError(error, url.origin, flags["request-timeout"]);
        });
      this.log(
        table(
          ["NAME", "ARGUMENTS", "DESCRIPTION"],
          tools.map((tool) => [
            printable(tool.name),
            printable(argumentList(tool.inputSchema)),
            printable((tool.description ?? "").split("\n")[0]),
          ]),
        ),
      );
      return {
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description ?? null,
          inputSchema: tool.inputSchema,
        })),
      };
    } finally {
      await mcp.close();
    }
  }

  private async callTool(given: string, tool: string, flags: FetchFlags) {
    if (flags.method !== undefined) {
      throw usageError("-X does not apply to a tool call", {
        code: "METHOD_NOT_ALLOWED",
        suggestions: ["drop -X; a tool's arguments go in -d"],
      });
    }
    const url = mcpUrl(given);
    const toolArgs = await toolArguments(flags.data);
    const output = await outputTarget(flags.output);
    const headers = headersFrom(flags.header);
    const settings = await this.settings(flags);
    requireSpendConsent(settings, flags);
    const timeoutSecs = flags["request-timeout"];

    const mcp = await waiting(`Connecting to ${url.origin}`, () =>
      connectMcp(url, headers, this.config.version),
    );
    try {
      // Unpaid first, without core: most tools charge nothing.
      const first = await waiting(`Calling ${tool}`, () =>
        callUnpaid(mcp, url, tool, toolArgs, timeoutSecs),
      );
      const required = paymentRequestIn(first);
      const offers = required ? offersIn(required) : [];

      if (flags["dry-run"]) {
        if (!required) {
          this.note("this tool did not ask for payment and answered the call");
          return {
            dryRun: true,
            offers: [],
            ...(await this.deliverTool(first, null, output)),
          };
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
        return this.deliverTool(first, null, output);
      }

      // shortcut: the unpaid answer is replayed so the tool runs once; drop it
      // when the SDK connects to core only once a tool asks to be paid.
      const call = { name: tool, arguments: toolArgs };
      return await withSession(
        settings,
        async (client) => {
          const answer = await waiting(`Paying ${tool}`, () =>
            client
              .callTool(
                replaying(mcp, first, url.href, timeoutSecs * 1000),
                call,
              )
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
          return this.deliverTool(answer, payment, output);
        },
        { spend: { perPayment: flags.max, payTo: flags["pay-to"] } },
      );
    } finally {
      await mcp.close();
    }
  }

  /** The tool's text to stdout or `--output`; exit code 1 for a tool error. */
  private async deliverTool(
    answer: unknown,
    payment: object | null,
    output?: string,
  ) {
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
    if (output) {
      const text = `${texts.map((part) => part.text).join("\n")}\n`;
      await writeFile(output, text);
      this.note(`${Buffer.byteLength(text)} bytes written to ${output}`);
    } else {
      for (const part of texts) this.log(printable(part.text));
    }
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
      ...(output ? { output } : {}),
    };
  }

  /**
   * The body to stdout or `--output`; exit code 1 for an HTTP error. It is
   * passed on as it arrives, so a large download takes no more memory than
   * a small one. Only `--json` to stdout reads it whole: the body is a field
   * of the document.
   */
  private async deliver(response: Response, output?: string) {
    if (response.status >= 400) {
      this.note(`HTTP ${response.status} ${response.statusText}`.trim());
      this.exitStatus(EXIT.failure);
    }
    const head = {
      status: response.status,
      headers: Object.fromEntries(response.headers),
    };
    if (output) {
      let written = output;
      let file: FileHandle;
      try {
        file = await open(output, "w");
      } catch (error) {
        // Checked before the request, so this is rare; the answer may have
        // been paid for, so it is kept somewhere rather than lost.
        written = join(tmpdir(), `4mica-fetch-${Date.now()}.out`);
        file = await open(written, "w");
        this.warning(
          `could not write ${output} (${(error as Error).message}); the body is in ${written}`,
        );
      }
      const bytes = await passOn(response, file.createWriteStream());
      if (written === output) this.note(`${bytes} bytes written to ${output}`);
      return { ...head, output: written };
    }
    if (!this.jsonEnabled()) {
      await passOn(response, process.stdout, { end: false });
      return head;
    }
    // JSON holds text. Bytes that are not text would be mangled as utf8, so
    // they go in as base64, and `bodyEncoding` says so.
    const bytes = Buffer.from(await response.arrayBuffer());
    const encoding = isUtf8(bytes) ? "utf8" : "base64";
    return {
      ...head,
      body: bytes.toString(encoding),
      bodyEncoding: encoding === "utf8" ? undefined : encoding,
    };
  }
}

/**
 * Writes a response's body to `sink` part by part, waiting when the sink is
 * full, and returns how many bytes went. A reader that has gone away
 * (`| head`) ends it quietly.
 */
async function passOn(
  response: Response,
  sink: Writable,
  options: { end?: boolean } = {},
): Promise<number> {
  let bytes = 0;
  try {
    if (response.body) {
      const body = Readable.fromWeb(response.body as ReadableStream);
      for await (const part of body as AsyncIterable<Buffer>) {
        bytes += part.byteLength;
        if (!sink.write(part)) await once(sink, "drain");
      }
    }
    if (options.end !== false) {
      sink.end();
      await once(sink, "finish");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPIPE") throw error;
  }
  return bytes;
}
