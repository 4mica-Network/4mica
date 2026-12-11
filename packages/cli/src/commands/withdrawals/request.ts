import { Args } from "@oclif/core";
import { allOf, amountInput } from "../../core/amount.js";
import { confirmFunds } from "../../core/confirm.js";
import { beginSending } from "../../core/outcome.js";
import { previewWithdrawalRequest } from "../../core/preview.js";
import { withSession } from "../../core/session.js";
import {
  paidElsewhere,
  wholeDeposit,
  withdrawalFields,
} from "../../core/withdrawal.js";
import { usageError } from "../../errors.js";
import { address, asset, dryRun, yes } from "../../flags.js";
import { NetworkCommand } from "../../network-command.js";
import { step } from "../../ui/log.js";

export default class WithdrawalsRequest extends NetworkCommand {
  static summary = "request a withdrawal from the deposit";
  static description =
    "Starts the grace period. Nothing is paid out until " +
    "`withdrawals finalize` is run after it. `all` asks for the whole deposit. " +
    "`--to` names another address to be paid: it is set with the request, " +
    "so changing it means cancelling and requesting again.";
  static aliases = ["withdraw"];
  static args = {
    amount: Args.string({
      description:
        'in whole units, such as 5 or 0.10, or all; "5 USDC" also works',
      required: true,
    }),
  };
  static flags = {
    asset,
    to: address({
      summary: "pay the withdrawal to this address instead of the wallet",
    }),
    "dry-run": dryRun,
    yes,
  };
  static examples = [
    "<%= config.bin %> <%= command.id %> 5 --asset USDC",
    "<%= config.bin %> withdraw 5 --asset USDC --yes",
    "<%= config.bin %> <%= command.id %> all --asset USDC",
    "<%= config.bin %> withdraw 5 --asset USDC --to 0x90F79bf6EB2c4f870365E785982E1f101E93b906",
  ];

  async run() {
    const { args, flags } = await this.parse(WithdrawalsRequest);
    const settings = await this.settings(flags);
    const all = allOf(args.amount, settings.asset);
    const given = all ? undefined : amountInput(args.amount, settings.asset);
    if (flags.to !== undefined && /^0x0{40}$/.test(flags.to)) {
      throw usageError("the zero address cannot be paid", {
        code: "BAD_ADDRESS",
        suggestions: ["leave --to out to be paid at this wallet"],
      });
    }

    return withSession(settings, async (client) => {
      const amount = given ?? (await wholeDeposit(client, all as string));
      const label = `${amount.amount} ${amount.asset}`;
      // Naming the wallet itself is the ordinary request.
      const to = paidElsewhere(flags.to, client.address);
      const preview = await previewWithdrawalRequest(
        settings,
        client,
        amount,
        to,
      );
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
        () =>
          to === undefined
            ? client.withdraw(amount)
            : client.withdraw(amount, { to }),
        `Withdrawal of ${label} requested`,
      );
      this.log(withdrawalFields(result));
      this.note("run `4mica withdrawals` to see when it can be finalized");
      return result;
    });
  }
}
