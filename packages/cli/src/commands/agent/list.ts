import { api, withEnvironment } from "../../core/platform.js";
import { env } from "../../flags.js";
import { PlatformCommand } from "../../platform-command.js";
import { table } from "../../ui/output.js";

export interface AgentSummary {
  id: string;
  slug: string | null;
  name: string;
  status: string;
  visibility: string;
  network: string;
  endpointUrl: string | null;
}

const PAGE_SIZE = 100;

export default class AgentList extends PlatformCommand {
  static summary = "list the agents on your 4mica account";
  static description =
    "Agents in the environment in use: --env, then `4mica env use`, then " +
    "production. Needs `4mica auth login` with agents:read.";
  static flags = { env };
  static examples = [
    "<%= config.bin %> <%= command.id %>",
    "<%= config.bin %> <%= command.id %> --env sandbox",
    "<%= config.bin %> <%= command.id %> --json",
  ];

  async run() {
    const { flags } = await this.parse(AgentList);
    const environment = await this.environment(flags.env);
    const session = await this.session(flags);
    const platform = withEnvironment(session.platform, environment.value);

    const agents: AgentSummary[] = [];
    for (let page = 1; ; page += 1) {
      const query = new URLSearchParams({
        limit: String(PAGE_SIZE),
        page: String(page),
        sort: "name",
      });
      const { items, total } = await api<{
        items: AgentSummary[];
        total: number;
      }>(platform, `/me/agents?${query}`, { token: session.token });
      agents.push(...items);
      if (items.length === 0 || agents.length >= total) break;
    }

    this.note(`environment: ${environment.value}`);
    this.log(
      table(
        [`AGENTS (${agents.length})`, "NAME", "STATUS", "NETWORK", "ENDPOINT"],
        agents.map((agent) => [
          agent.slug ?? agent.id,
          agent.name,
          agent.status.toLowerCase(),
          agent.network.toLowerCase().replaceAll("_", "-"),
          agent.endpointUrl ?? "",
        ]),
      ),
    );
    if (agents.length === 0) {
      this.note(
        `no agents in ${environment.value} yet; create one in the dashboard`,
      );
    }
    return {
      environment: environment.value,
      agents: agents.map(
        ({ id, slug, name, status, visibility, network, endpointUrl }) => ({
          id,
          slug,
          name,
          status,
          visibility,
          network,
          endpointUrl,
        }),
      ),
    };
  }
}
