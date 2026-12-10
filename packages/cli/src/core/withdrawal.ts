import type { WithdrawResult } from "@4mica/sdk";
import type { AmountSpec } from "@4mica/sdk/amounts";
import { fields } from "../ui/output.js";
import type { withSession } from "./session.js";

type Client = Parameters<Parameters<typeof withSession>[1]>[0];

/**
 * The address a withdrawal pays when that is not the wallet itself:
 * the one worth showing, since everything else pays the wallet.
 */
export const paidElsewhere = (
  recipient: string | undefined,
  wallet: string,
): string | undefined =>
  recipient !== undefined && recipient.toLowerCase() !== wallet.toLowerCase()
    ? recipient
    : undefined;

export const withdrawalFields = (result: WithdrawResult): string =>
  fields([
    ["asset", result.asset.symbol],
    ["paid to", result.recipient],
    ["transaction", result.txHash],
    ["network", result.network],
    ["explorer", result.explorerUrl],
  ]);

/** The deposit as the contract counts it: the most a withdrawal can ask for. */
export async function depositOnChain(
  client: Client,
  token: string,
): Promise<bigint> {
  const gateway = await (await client.lowLevel()).ctx.gateway();
  const held = (await gateway.getUserAssets()).find(
    (a) => a.asset.toLowerCase() === token.toLowerCase(),
  );
  return held?.collateral ?? 0n;
}

/** The amount `all` stands for: the whole deposit. */
export async function wholeDeposit(
  client: Client,
  asset: string,
): Promise<AmountSpec> {
  const { formatUnits } = await import("@4mica/sdk/amounts");
  const { asset: token } = await client.balance(asset);
  const deposited = await depositOnChain(client, token.address);
  return { amount: formatUnits(deposited, token.decimals), asset };
}
