import { Flags } from "@oclif/core";
import { requireAsset } from "../core/amount.js";
import {
  amountFields,
  formatAmount,
  listAssets,
  resolveAsset,
} from "../core/assets.js";
import { withSession } from "../core/session.js";
import { networkName } from "../core/settings.js";
import { asset, onchainCycle } from "../flags.js";
import { NetworkCommand } from "../network-command.js";
import { table } from "../ui/output.js";

export default class Payments extends NetworkCommand {
  static summary = "list the guarantees this wallet was paid with in a cycle";
  static description =
    "What this wallet has been paid, as a seller, in one settlement cycle: " +
    "the open cycle of the asset, or the one --cycle names. Each line is a " +
    "guarantee a payer issued to this wallet, with where it stands in " +
    "settlement. `4mica cycles positions` lists the closed cycles still to " +
    "settle.";
  static flags = {
    asset,
    cycle: onchainCycle({
      exclusive: ["asset"],
      summary:
        "a cycle other than the open one, as `cycles positions` names it",
    }),
    limit: Flags.integer({
      min: 1,
      max: 500,
      helpValue: "<n>",
      summary: "at most n guarantees; core's default is 100",
    }),
    after: Flags.string({
      helpValue: "<cursor>",
      summary: "the page after this one: the nextCursor --json printed",
    }),
  };
  static examples = [
    "<%= config.bin %> <%= command.id %> --asset USDC",
    "<%= config.bin %> <%= command.id %> --cycle 0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:1767225600 --json",
    "<%= config.bin %> <%= command.id %> --asset USDC --limit 20 --json",
  ];

  async run() {
    const { flags } = await this.parse(Payments);
    const settings = await this.settings(flags);
    // Checked before connecting: with no --cycle, the asset picks the cycle.
    const wanted: { cycleId: string } | { asset: string } = flags.cycle
      ? { cycleId: flags.cycle }
      : { asset: requireAsset(settings.asset?.value) };

    return withSession(settings, async (client) => {
      const { payment } = await client.lowLevel();
      const openCycle = async (name: string) => {
        const token = await resolveAsset(settings, client, name);
        return (await payment.activeCycle(token.address)).cycleId;
      };
      const cycleId =
        "cycleId" in wanted ? wanted.cycleId : await openCycle(wanted.asset);
      const page = await payment.listReceived(cycleId, {
        limit: flags.limit,
        after: flags.after,
      });
      const assets = await listAssets(settings, client);
      const received = await Promise.all(
        page.guarantees.map(async (g) => ({
          shown: await formatAmount(assets, page.assetAddress, g.amount),
          from: g.payer,
          ...(await amountFields(assets, page.assetAddress, g.amount)),
          status: g.status,
          signedAt: new Date(g.timestamp * 1000),
          reqId: g.reqId,
          guaranteeId: g.guaranteeId,
        })),
      );

      this.note(`network: ${networkName(settings)}`);
      this.note(`cycle: ${page.cycleIdText}`);
      this.log(
        table(
          ["FROM", "AMOUNT", "STATUS", "SIGNED", "REQUEST"],
          received.map((g) => [
            g.from,
            g.shown,
            g.status,
            g.signedAt.toISOString(),
            g.reqId.toString(),
          ]),
        ),
      );
      if (received.length === 0) this.note("no payments in this cycle");
      if (page.nextCursor) this.note(`more: add --after ${page.nextCursor}`);
      return {
        cycle: page.cycleIdText,
        cycleId: page.cycleId,
        guarantees: received.map(({ shown: _, ...g }) => g),
        nextCursor: page.nextCursor ?? null,
      };
    });
  }
}
