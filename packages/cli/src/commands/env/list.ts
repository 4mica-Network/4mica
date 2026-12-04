import { BaseCommand } from "../../base.js";
import { ENVIRONMENTS } from "../../core/environment.js";
import { table } from "../../ui/output.js";

const ABOUT = {
  sandbox: "test networks, private resources, tunnels",
  production: "live APIs and agents, real payments",
} as const;

export default class EnvList extends BaseCommand {
  static summary = "list the environments and mark the one in use";
  static description =
    "Sandbox and production hold separate agents, APIs, wallets, keys and " +
    "payments on the same account. Sandbox runs on test networks only and " +
    "is never public.";
  static examples = [
    "<%= config.bin %> <%= command.id %>",
    "<%= config.bin %> <%= command.id %> --json",
  ];

  async run() {
    await this.parse(EnvList);
    const current = await this.environment();
    this.log(
      table(
        ["", "ENVIRONMENT", "FOR"],
        ENVIRONMENTS.map((name) => [
          name === current.value ? "*" : "",
          name,
          ABOUT[name],
        ]),
      ),
    );
    return {
      current: current.value,
      environments: ENVIRONMENTS.map((name) => ({
        name,
        current: name === current.value,
      })),
    };
  }
}
