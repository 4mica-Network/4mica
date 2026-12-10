import { withSession } from "../../core/session.js";
import { paidElsewhere } from "../../core/withdrawal.js";
import { NetworkCommand } from "../../network-command.js";
import { table } from "../../ui/output.js";

export default class Withdrawals extends NetworkCommand {
  static summary = "list pending withdrawals and when each can be finalized";
  static description =
    "A withdrawal is requested first and paid out by `withdrawals finalize` " +
    "once its grace period has passed. PAID-TO is shown when a withdrawal " +
    "pays an address other than the wallet.";
  static examples = [
    "<%= config.bin %> <%= command.id %>",
    "<%= config.bin %> <%= command.id %> request 5 --asset USDC",
    "<%= config.bin %> <%= command.id %> finalize --asset USDC",
  ];

  async run() {
    const { flags } = await this.parse(Withdrawals);
    const settings = await this.settings(flags);
    return withSession(settings, async (client) => {
      const pending = await client.withdrawals();
      const paidTo = pending.map((w) =>
        paidElsewhere(w.recipient, client.address),
      );
      const elsewhere = paidTo.some((to) => to !== undefined);
      this.log(
        table(
          [
            "ASSET",
            "AMOUNT",
            "REQUESTED",
            "READY-AT",
            "STATE",
            ...(elsewhere ? ["PAID-TO"] : []),
          ],
          pending.map((w, i) => [
            w.asset.symbol,
            w.amount,
            w.requestedAt.toISOString(),
            w.readyAt.toISOString(),
            w.ready ? "ready" : "waiting",
            ...(elsewhere ? [paidTo[i] ?? "this wallet"] : []),
          ]),
        ),
      );
      if (pending.length === 0) this.note("no pending withdrawals");
      return pending;
    });
  }
}
