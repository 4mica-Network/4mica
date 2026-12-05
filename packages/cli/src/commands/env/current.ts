import { BaseCommand } from "../../base.js";
import { env } from "../../flags.js";

const FROM = {
  flag: "--env",
  config: "set with `4mica env use`",
  default: "the default",
} as const;

export default class EnvCurrent extends BaseCommand {
  static summary = "show the environment commands act in";
  static description =
    "--env wins, then the environment chosen with `4mica env use`, then " +
    "production.";
  static flags = { env };
  static examples = [
    "<%= config.bin %> <%= command.id %>",
    "<%= config.bin %> <%= command.id %> --json",
  ];

  async run() {
    const { flags } = await this.parse(EnvCurrent);
    const current = await this.environment(flags.env);
    this.log(`${current.value} (${FROM[current.source]})`);
    return { environment: current.value, source: current.source };
  }
}
