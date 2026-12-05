import { Args } from "@oclif/core";
import { BaseCommand } from "../../base.js";
import { readConfig, writeConfig } from "../../core/config-file.js";
import { ENVIRONMENTS, parseEnvironment } from "../../core/environment.js";

export default class EnvUse extends BaseCommand {
  static summary = "choose the environment commands act in";
  static description =
    "Saved in the config file. A command's --env still wins for that run.";
  static args = {
    environment: Args.string({
      description: ENVIRONMENTS.join(" or "),
      required: true,
    }),
  };
  static examples = [
    "<%= config.bin %> <%= command.id %> sandbox",
    "<%= config.bin %> <%= command.id %> production",
  ];

  async run() {
    const { args } = await this.parse(EnvUse);
    const next = parseEnvironment(args.environment);
    const previous = await this.environment();
    const config = await readConfig(this.config.configDir);
    await writeConfig(this.config.configDir, { ...config, environment: next });
    this.note(
      next === "production"
        ? "now using production: commands act on live resources"
        : "now using sandbox: test networks and private resources only",
    );
    return { environment: next, previous: previous.value };
  }
}
