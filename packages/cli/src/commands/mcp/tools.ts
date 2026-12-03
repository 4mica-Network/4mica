import { Args } from "@oclif/core";
import { connectMcp, mcpError, mcpUrl } from "../../core/mcp.js";
import { headersFrom, spendFlags } from "../../core/paying.js";
import { NetworkCommand } from "../../network-command.js";
import { waiting } from "../../ui/log.js";
import { printable, table } from "../../ui/output.js";

interface InputSchema {
  properties?: Record<string, unknown>;
  required?: string[];
}

function argumentList(schema: InputSchema): string {
  const required = new Set(schema.required ?? []);
  return Object.keys(schema.properties ?? {})
    .map((name) => (required.has(name) ? name : `${name}?`))
    .join(", ");
}

export default class McpTools extends NetworkCommand {
  static summary = "list the tools an MCP server offers";
  static description =
    "Lists each tool's name, arguments (optional ones end in ?) and " +
    "description. A tool's price is not listed, since MCP servers say it " +
    "only when the tool is called: `4mica mcp call <url> <tool> --dry-run` " +
    "shows it. --json has each tool's full input schema.";
  static args = {
    url: Args.string({ description: "the MCP server's url", required: true }),
  };
  static flags = { header: spendFlags.header };
  static examples = [
    "<%= config.bin %> <%= command.id %> https://seller.example/mcp",
    '<%= config.bin %> <%= command.id %> https://seller.example/mcp -H "authorization: Bearer $TOKEN"',
  ];

  async run() {
    const { args, flags } = await this.parse(McpTools);
    const url = mcpUrl(args.url);
    const headers = headersFrom(flags.header);
    // For the request timeout and proxy.
    await this.settings(flags);
    const timeout = flags["request-timeout"] * 1000;

    const mcp = await waiting(`Connecting to ${url.origin}`, () =>
      connectMcp(url, headers, this.config.version),
    );
    try {
      const tools = [];
      let cursor: string | undefined;
      try {
        do {
          const page = await mcp.listTools({ cursor }, { timeout });
          tools.push(...page.tools);
          cursor = page.nextCursor;
        } while (cursor);
      } catch (error) {
        throw mcpError(error, url.origin, flags["request-timeout"]);
      }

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
}
