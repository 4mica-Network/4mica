import { once } from "node:events";
import { readFileSync, unlinkSync } from "node:fs";
import { open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import type { FourMica } from "@4mica/sdk";
import { Args, Flags } from "@oclif/core";
import { forgetPayments } from "../core/outcome.js";
import { runtime } from "../core/runtime.js";
import { connect, walletAddress } from "../core/session.js";
import { isKnownSafe, networkName } from "../core/settings.js";
import { errorJson, failure, toCliError, usageError } from "../errors.js";
import { address } from "../flags.js";
import { NetworkCommand } from "../network-command.js";

const HOST = "127.0.0.1";

// Not forwarded: hop-by-hop headers belong to one connection (RFC 9110
// §7.6.1); fetch sets `host` and `content-length` for the upstream request
// itself, and refuses `expect`, which curl sends for bodies over 1 KB.
const DROPPED_REQUEST = new Set([
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
// fetch hands back the body decompressed, so the upstream's
// `content-encoding` and `content-length` no longer describe it.
const DROPPED_RESPONSE = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** What `--state-file` holds while the proxy runs. */
interface ProxyState {
  pid: number;
  url?: string;
  upstream?: string;
  address?: string;
  network?: string;
}

/** Maps a proxy request path to the upstream: `/x?y` becomes `<upstream path>/x?y`, and `/` becomes the upstream path. */
export function upstreamUrl(upstream: URL, requestUrl: string): URL {
  const incoming = new URL(requestUrl, "http://proxy");
  const base = upstream.pathname.replace(/\/+$/, "");
  const target = new URL(upstream);
  // Set on a copy of the upstream, not resolved from a string: a path that
  // starts with `//` would be read as another host.
  target.pathname =
    incoming.pathname === "/" && base ? base : `${base}${incoming.pathname}`;
  target.search = incoming.search;
  return target;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

async function readState(path: string): Promise<ProxyState | undefined> {
  try {
    const state = JSON.parse(await readFile(path, "utf8")) as ProxyState;
    return Number.isInteger(state?.pid) ? state : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Creates the state file exclusively, so only one proxy runs per file. Fails
 * with PROXY_RUNNING if the file names a running process; if that process
 * has exited, deletes the file and tries again.
 */
async function claimStateFile(path: string): Promise<void> {
  for (;;) {
    try {
      const file = await open(path, "wx", 0o600);
      await file.writeFile(JSON.stringify({ pid: process.pid }));
      await file.close();
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const other = await readState(path);
    if (other && alive(other.pid)) {
      throw failure(
        `a proxy is already running for ${path}${other.url ? ` at ${other.url}` : ` (pid ${other.pid})`}`,
        {
          code: "PROXY_RUNNING",
          details: other,
          suggestions: [
            "use it: its url is in the state file",
            `or stop it first: kill ${other.pid}`,
          ],
        },
      );
    }
    await unlink(path).catch(() => {});
  }
}

/** Deletes the state file if it still names this process. Synchronous so it can run in an `exit` handler. */
function releaseStateFile(path: string): void {
  try {
    const state = JSON.parse(readFileSync(path, "utf8")) as ProxyState;
    if (state.pid === process.pid) unlinkSync(path);
  } catch {}
}

/** Writes a temporary file and renames it over `path`, so a reader never sees a partly written file. */
async function writeState(path: string, state: ProxyState): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temporary, path);
}

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

export default class ProxyCommand extends NetworkCommand {
  static summary = "pay for every request to a url from a local address";
  static description =
    "Listens on 127.0.0.1 and forwards each request to the upstream url, " +
    "paying the ones that answer 402 as `fetch` does, from this wallet. " +
    "A request for /path goes to <upstream>/path. Point a tool that cannot " +
    "pay, such as an RPC client, at the url it prints. It pays HTTP 402s " +
    "only: an MCP tool asks to be paid inside its answer, so it passes " +
    "through unpaid; use `4mica fetch --mcp` for those.\n\n" +
    "It runs until Ctrl-C, SIGTERM, or --idle-timeout seconds without a " +
    "request. It does not ask before paying: --max is the consent, per " +
    "payment, and --total caps what it pays in all while it runs. Anywhere " +
    "that may be real funds --max or --yes is required, as for `fetch`.\n\n" +
    "Anything on this machine that can reach the port can spend through " +
    "it, so keep --total small. One proxy pays from one wallet: start one " +
    "per wallet.\n\n" +
    "--sign-in sends x402's SIGN-IN-WITH-X header with each request: a " +
    "signed message that shows the upstream this wallet's address. It is " +
    "not a payment.\n\n" +
    "--state-file names a file that holds its pid and url while it runs, " +
    "so a script can start it once and reuse it. Starting a second proxy " +
    "for a file whose proxy is still running fails with PROXY_RUNNING.";
  static enableJsonFlag = false;
  static args = {
    upstream: Args.string({
      description: "the url requests are forwarded to",
      required: true,
    }),
  };
  static flags = {
    port: Flags.integer({
      char: "p",
      default: 0,
      helpValue: "<port>",
      max: 65_535,
      min: 0,
      summary: "port to listen on; 0 picks a free one, printed at start",
    }),
    "idle-timeout": Flags.integer({
      helpValue: "<seconds>",
      min: 1,
      summary: "stop after this many seconds without a request",
    }),
    "state-file": Flags.string({
      helpValue: "<path>",
      summary: "write the pid and url here while running, and remove it after",
    }),
    max: Flags.string({
      helpValue: '<"amount asset">',
      multiple: true,
      multipleNonGreedy: true,
      summary:
        'most to pay for one request, such as "0.01 USDC"; repeat per asset',
    }),
    total: Flags.string({
      helpValue: '<"amount asset">',
      multiple: true,
      multipleNonGreedy: true,
      summary:
        'most to pay in all while it runs, such as "1 USDC"; repeat per asset',
    }),
    "pay-to": address({
      multiple: true,
      multipleNonGreedy: true,
      summary: "only pay this address; repeat for more",
    }),
    "sign-in": Flags.boolean({
      summary:
        "tell the upstream which wallet is calling, with a signed message on each request",
    }),
    yes: Flags.boolean({
      char: "y",
      summary:
        "on a network that may be real funds, pay up to 1 USDC a request without --max",
    }),
  };
  static examples = [
    '<%= config.bin %> <%= command.id %> https://rpc.example.com --port 8545 --max "0.01 USDC" --total "1 USDC"',
    "<%= config.bin %> <%= command.id %> https://rpc.example.com --idle-timeout 600 --state-file ~/.cache/proxy.json",
  ];

  async run(): Promise<void> {
    const { args, flags } = await this.parse(ProxyCommand);
    if (
      !URL.canParse(args.upstream) ||
      !/^https?:$/.test(new URL(args.upstream).protocol)
    ) {
      throw usageError(`"${args.upstream}" is not an http(s) url`, {
        code: "BAD_URL",
      });
    }
    const upstream = new URL(args.upstream);
    const settings = await this.settings(flags);
    if (!isKnownSafe(settings) && !flags.max && !flags.yes) {
      throw usageError(
        `${networkName(settings)} may be real funds: say how much this may pay`,
        {
          code: "MAX_REQUIRED",
          suggestions: [
            'pass --max, such as --max "0.01 USDC", and --total',
            "or --yes to allow up to 1 USDC per payment",
          ],
        },
      );
    }

    const stateFile = flags["state-file"];
    const forgetStateFile = () => {
      if (stateFile) releaseStateFile(stateFile);
    };
    if (stateFile) {
      await claimStateFile(stateFile);
      // Ctrl-C exits from BaseCommand's SIGINT handler, so run() never gets
      // to its own cleanup; this handler deletes the file instead.
      process.once("exit", forgetStateFile);
    }

    let client: FourMica;
    try {
      client = await connect(settings, {
        spend: {
          perPayment: flags.max,
          total: flags.total,
          payTo: flags["pay-to"],
        },
      });
    } catch (error) {
      forgetStateFile();
      throw error;
    }

    let stop: (reason: string) => void = () => {};
    const stopped = new Promise<string>((resolve) => {
      stop = resolve;
    });
    const idleMs = (flags["idle-timeout"] ?? 0) * 1000;
    let idleTimer: NodeJS.Timeout | undefined;
    const armIdle = () => {
      if (!idleMs) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(
        () => stop(`no request for ${flags["idle-timeout"]}s`),
        idleMs,
      );
    };
    let inFlight = 0;

    const server = createServer((request, response) => {
      clearTimeout(idleTimer);
      inFlight += 1;
      this.forward(
        client,
        upstream,
        flags["sign-in"],
        request,
        response,
      ).finally(() => {
        inFlight -= 1;
        if (inFlight === 0) {
          // Every payment sent so far has been answered. Clear them so that
          // Ctrl-C does not report them as possibly still in flight.
          forgetPayments();
          armIdle();
        }
      });
    });

    try {
      server.listen(flags.port, HOST);
      await once(server, "listening");
    } catch (error) {
      await client.close();
      forgetStateFile();
      if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
        throw usageError(`port ${flags.port} is already in use`, {
          code: "PORT_IN_USE",
          suggestions: ["pick another with --port, or --port 0 for any"],
        });
      }
      throw error;
    }

    const url = `http://${HOST}:${(server.address() as AddressInfo).port}`;
    const payer = await walletAddress(settings);
    if (stateFile) {
      await writeState(stateFile, {
        pid: process.pid,
        url,
        upstream: upstream.href,
        address: payer,
        network: networkName(settings),
      });
    }
    runtime.serving = true;
    const onTerm = () => stop("SIGTERM");
    process.once("SIGTERM", onTerm);
    armIdle();

    this.log(url);
    this.note(
      `forwarding to ${upstream.href}, paying from ${payer} on ${networkName(settings)}`,
    );

    const reason = await stopped;
    process.off("SIGTERM", onTerm);
    clearTimeout(idleTimer);
    server.close();
    server.closeAllConnections();
    await client.close();
    forgetStateFile();
    process.off("exit", forgetStateFile);
    runtime.serving = false;
    this.note(`stopped: ${reason}`);
  }

  private async forward(
    client: FourMica,
    upstream: URL,
    signIn: boolean,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const method = request.method ?? "GET";
    const path = request.url ?? "/";
    try {
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (value === undefined || DROPPED_REQUEST.has(name)) continue;
        for (const each of Array.isArray(value) ? value : [value]) {
          headers.append(name, each);
        }
      }
      const body = await bodyOf(request);
      const answer = await client.fetch(upstreamUrl(upstream, path), {
        method,
        headers,
        body: body.length > 0 ? body : undefined,
        signIn,
      });

      const paid = client.paymentFor(answer);
      this.note(
        `${method} ${path} ${answer.status}` +
          (paid ? `, paid ${paid.amount} ${paid.asset.symbol}` : ""),
      );
      const relayed: Record<string, string | string[]> = {};
      for (const [name, value] of answer.headers) {
        if (!DROPPED_RESPONSE.has(name)) relayed[name] = value;
      }
      const cookies = answer.headers.getSetCookie();
      if (cookies.length > 0) relayed["set-cookie"] = cookies;
      response.writeHead(answer.status, answer.statusText, relayed);
      if (answer.body) {
        await pipeline(
          Readable.fromWeb(answer.body as ReadableStream),
          response,
        );
      } else {
        response.end();
      }
    } catch (error) {
      const json = errorJson(toCliError(error));
      this.warning(`${method} ${path}: ${json.error.message}`);
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response
        .writeHead(json.error.code === "OVER_SPEND_LIMIT" ? 402 : 502, {
          "content-type": "application/json",
        })
        .end(JSON.stringify(json));
    }
  }
}
