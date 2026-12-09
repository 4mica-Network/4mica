import { Args } from "@oclif/core";
import { allOf, amountInput } from "../../core/amount.js";
import { confirmFunds } from "../../core/confirm.js";
import { beginSending } from "../../core/outcome.js";
import { previewWithdrawalRequest } from "../../core/preview.js";
import { withSession } from "../../core/session.js";
import { wholeDeposit, withdrawalFields } from "../../core/withdrawal.js";
import { asset, dryRun, yes } from "../../flags.js";
import { NetworkCommand } from "../../network-command.js";
import { step } from "../../ui/log.js";

export default class WithdrawalsRequest extends NetworkCommand {
  static summary = "request a withdrawal from the deposit";
  static description =
    "Starts the grace period. Nothing is paid out until " +
    "`withdrawals finalize` is run after it. `all` asks for the whole deposit.";
  static aliases = ["withdraw"];
  static args = {
    amount: Args.string({
      description:
        'in whole units, such as 5 or 0.10, or all; "5 USDC" also works',
      required: true,
    }),
  };
  static flags = { asset, "dry-run": dryRun, yes };
  static examples = [
    "<%= config.bin %> <%= command.id %> 5 --asset USDC",
    "<%= config.bin %> withdraw 5 --asset USDC --yes",
    "<%= config.bin %> <%= command.id %> all --asset USDC",
  ];

  async run() {
    const { args, flags } = await this.parse(WithdrawalsRequest);
    const settings = await this.settings(flags);
    const all = allOf(args.amount, settings.asset);
    const given = all ? undefined : amountInput(args.amount, settings.asset);

    return withSession(settings, async (client) => {
      const amount = given ?? (await wholeDeposit(client, all as string));
      const label = `${amount.amount} ${amount.asset}`;
      const preview = await previewWithdrawalRequest(settings, client, amount);
      if (flags["dry-run"]) {
        this.showPreview(preview);
        return preview;
      }

      await confirmFunds(preview, settings, flags);
      beginSending(`the withdrawal request for ${label}`, [
        "4mica withdrawals",
      ]);
      const result = await step(
        `Requesting a withdrawal of ${label}`,
        () => client.withdraw(amount),
        `Withdrawal of ${label} requested`,
      );
      this.log(withdrawalFields(result));
      this.note("run `4mica withdrawals` to see when it can be finalized");
      return result;
    });
  }
}
