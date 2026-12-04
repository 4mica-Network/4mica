import { withSession } from "../../core/session.js";
import { NetworkCommand } from "../../network-command.js";
import { table } from "../../ui/output.js";

export default class CyclesPositions extends NetworkCommand {
  static summary = "list what this wallet owes and is owed in closed cycles";
  static description =
    "One line per asset and closed cycle in which this wallet still has a " +
    "net amount to pay or to collect, soonest deadline first. Pass the " +
    "CYCLE column to `cycles pay` as a debtor, or to `cycles claim` as a " +
    "creditor. Until a cycle's commit is confirmed on-chain, its times are " +
    "core's estimate.";
  static examples = [
    "<%= config.bin %> <%= command.id %>",
    "<%= config.bin %> <%= command.id %> --json",
  ];

  async run() {
    const { flags } = await this.parse(CyclesPositions);
    const settings = await this.settings(flags);
    return withSession(settings, async (client) => {
      const positions = await client.positions();
      this.log(
        table(
          ["ASSET", "ROLE", "AMOUNT", "CYCLE", "PAY-BY", "FINAL-AT"],
          positions.map((p) => [
            p.asset.symbol,
            p.role,
            p.amount,
            p.cycle,
            p.payBy.toISOString(),
            p.commitConfirmed
              ? p.finalAt.toISOString()
              : `${p.finalAt.toISOString()} (estimate)`,
          ]),
        ),
      );
      if (positions.length === 0) this.note("nothing to pay or claim");
      return positions;
    });
  }
}
