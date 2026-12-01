/**
 * Rewrites payment amounts stored in base units into display units.
 *
 * POST /v1/payments stored whatever unit the seller reported until it began
 * normalizing to display units, so older rows mix the two and the dashboard's
 * volume sums add wei to ether. A row is only rewritten when its own
 * guarantee receipt proves the stored amount is the base-unit value; rows
 * without a receipt are listed and left alone, since "1" could be either.
 *
 * Read-only by default.
 *
 *   pnpm --filter @4mica/be payments:normalize-amounts            # report only
 *   pnpm --filter @4mica/be payments:normalize-amounts --apply    # rewrite
 */
import { fileURLToPath } from "node:url";
import { findPaymentAsset, type PaymentNetwork } from "@4mica/rules";
import { GuaranteeReceipt } from "@4mica/sdk";
import { formatUnits } from "@4mica/sdk/amounts";
import { config as loadEnv } from "dotenv";

loadEnv({
  path: fileURLToPath(new URL("../.env", import.meta.url)),
  quiet: true,
});
loadEnv({ quiet: true });

const { disconnect, prisma } = await import("@4mica/db");

const apply = process.argv.includes("--apply");

const baseUnits = (amount: string): bigint | null =>
  /^\d+(\.0*)?$/.test(amount) ? BigInt(amount.split(".")[0]) : null;

try {
  const rows = await prisma.payment.findMany({
    select: {
      id: true,
      network: true,
      assetAddress: true,
      amount: true,
      guaranteeClaims: true,
    },
    orderBy: { createdAt: "asc" },
  });

  const rewrites: { id: string; from: string; to: string }[] = [];
  const unprovable: { id: string; amount: string }[] = [];

  for (const row of rows) {
    const amount = row.amount.toFixed();
    const decimals = findPaymentAsset(
      row.network as PaymentNetwork,
      row.assetAddress,
    )?.decimals;
    const whole = baseUnits(amount);
    if (!decimals || whole === null) {
      continue;
    }

    if (!row.guaranteeClaims) {
      if (whole >= 10n ** BigInt(decimals)) {
        unprovable.push({ id: row.id, amount });
      }
      continue;
    }

    try {
      const guaranteed = new GuaranteeReceipt(
        row.guaranteeClaims,
        "0x",
      ).guarantee().amount;
      if (guaranteed === whole) {
        rewrites.push({
          id: row.id,
          from: amount,
          to: formatUnits(guaranteed, decimals),
        });
      }
    } catch {
      unprovable.push({ id: row.id, amount });
    }
  }

  for (const { id, from, to } of rewrites) {
    console.log(`  ${id}  ${from} -> ${to}`);
  }
  console.log(
    `${rewrites.length} of ${rows.length} payment(s) hold their receipt's base-unit amount.`,
  );

  if (unprovable.length > 0) {
    console.log(
      `\n${unprovable.length} payment(s) look like base units but carry no readable receipt; left as they are:`,
    );
    for (const { id, amount } of unprovable) {
      console.log(`  ${id}  ${amount}`);
    }
  }

  if (apply) {
    await prisma.$transaction(
      rewrites.map(({ id, to }) =>
        prisma.payment.update({ where: { id }, data: { amount: to } }),
      ),
    );
    console.log(`\nRewrote ${rewrites.length} payment(s).`);
  } else if (rewrites.length > 0) {
    console.log("\nDry run — nothing written. Re-run with --apply to rewrite.");
  }
} finally {
  await disconnect();
}
