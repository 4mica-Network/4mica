import { Flags } from "@oclif/core";
import { withEnvironment } from "../core/platform.js";
import { runtime } from "../core/runtime.js";
import {
  openTunnel,
  sandboxOnly,
  type TunnelEnd,
  type TunnelField,
} from "../core/tunnel/session.js";
import { failure } from "../errors.js";
import { env } from "../flags.js";
import { PlatformCommand } from "../platform-command.js";
import { fields } from "../ui/output.js";

const FIELDS: Record<string, TunnelField> = {
  endpoint: "ENDPOINT",
  x402: "X402_ENDPOINT",
};

const ENDINGS: Record<Exclude<TunnelEnd, "stopped">, string> = {
  expired: "the tunnel reached its time limit or missed its lease",
  session_revoked: "this cli session was signed out or revoked",
  closed_by_platform: "the platform ended it",
};

export default class Tunnel extends PlatformCommand {
  static summary = "expose a local agent or API through a sandbox tunnel";
  static description =
    "Opens a public https URL that forwards to a server on this machine and " +
    "points your sandbox agent's (or API's) endpoint at it while the tunnel " +
    "runs. When it stops, with Ctrl-C or otherwise, the previous endpoint " +
    "is put back. Sandbox only: production endpoints are never touched. " +
    "Needs `4mica auth login` with tunnels:write.";
  static flags = {
    env,
    agent: Flags.string({
      exactlyOne: ["agent", "api"],
      helpValue: "<slug>",
      summary: "the sandbox agent to point at the tunnel",
    }),
    api: Flags.string({
      helpValue: "<slug>",
      summary: "the sandbox API to point at the tunnel",
    }),
    port: Flags.integer({
      char: "p",
      max: 65_535,
      min: 1,
      required: true,
      summary: "the port your local server listens on",
    }),
    host: Flags.string({
      default: "127.0.0.1",
      helpValue: "<host>",
      summary: "the host your local server listens on",
    }),
    field: Flags.string({
      default: "endpoint",
      options: Object.keys(FIELDS),
      summary: "which endpoint to swap: the service endpoint or the x402 one",
    }),
  };
  static examples = [
    "<%= config.bin %> <%= command.id %> --agent my-agent --port 3000",
    "<%= config.bin %> <%= command.id %> --agent my-agent --port 3000 --env sandbox",
    "<%= config.bin %> <%= command.id %> --api my-api --port 8080 --field x402",
  ];

  async run() {
    const { flags } = await this.parse(Tunnel);
    const environment = await this.environment(flags.env);
    if (environment.value !== "sandbox") throw sandboxOnly();

    const session = await this.session(flags);
    const platform = withEnvironment(session.platform, "sandbox");
    const target = flags.agent
      ? { kind: "agent" as const, slug: flags.agent }
      : { kind: "api" as const, slug: flags.api as string };
    const local = { host: flags.host, port: flags.port };

    this.note("environment: sandbox");
    this.note(`opening a tunnel to http://${flags.host}:${flags.port}…`);

    const tunnel = await openTunnel({
      platform,
      token: session.token,
      target,
      field: FIELDS[flags.field],
      local,
      onRequest: ({ method, path, status, ms }) =>
        this.note(`${method} ${path} ${status} ${ms}ms`),
      onWarning: (message) => this.warning(message),
    });

    let interrupts = 0;
    const onSignal = () => {
      interrupts += 1;
      if (interrupts > 1) process.exit(130);
      this.note("stopping the tunnel and restoring the endpoint…");
      void tunnel.close();
    };
    runtime.handlesInterrupt = true;
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);

    this.log(
      fields([
        ["url", tunnel.url],
        [target.kind, `${target.slug} (${flags.field})`],
        ["forwards to", `http://${flags.host}:${flags.port}`],
        ["ends by", tunnel.expiresAt],
      ]),
    );
    this.note(
      `your sandbox ${target.kind} now points at ${tunnel.url}; press Ctrl-C to stop and restore it`,
    );

    const end = await tunnel.ended;
    await tunnel.close();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    runtime.handlesInterrupt = false;

    const result = {
      environment: "sandbox",
      tunnel: {
        id: tunnel.id,
        url: tunnel.url,
        target,
        field: tunnel.field,
      },
      ended: end,
    };
    if (end !== "stopped") {
      throw failure(`the tunnel closed: ${ENDINGS[end]}`, {
        code: end === "expired" ? "TUNNEL_EXPIRED" : "SESSION_INVALID",
        suggestions: ["start it again with `4mica tunnel`"],
      });
    }
    this.note("tunnel stopped; the sandbox endpoint is restored");
    return result;
  }
}
