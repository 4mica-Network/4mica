import type { Guarantee } from "@4mica/sdk";
import { zeroAddress } from "viem";

export interface ReportedGuarantee {
  reqId: string;
  payerAddress: string;
  recipientAddress: string;
  assetAddress?: string | null;
  amount: string;
}

export const toUnits = (amount: string, decimals: number): bigint | null => {
  const [whole, fraction = ""] = amount.split(".");
  if (!/^0*$/.test(fraction.slice(decimals))) {
    return null;
  }
  return BigInt(whole + fraction.slice(0, decimals).padEnd(decimals, "0"));
};

export const guaranteeMismatch = (
  guarantee: Guarantee,
  report: ReportedGuarantee,
  decimals: number,
): keyof ReportedGuarantee | null => {
  if (guarantee.reqId !== BigInt(report.reqId)) {
    return "reqId";
  }
  if (guarantee.client.toLowerCase() !== report.payerAddress.toLowerCase()) {
    return "payerAddress";
  }
  if (
    guarantee.recipient.toLowerCase() !== report.recipientAddress.toLowerCase()
  ) {
    return "recipientAddress";
  }
  if (
    guarantee.asset.toLowerCase() !==
    (report.assetAddress ?? zeroAddress).toLowerCase()
  ) {
    return "assetAddress";
  }
  if (
    guarantee.amount !== toUnits(report.amount, 0) &&
    guarantee.amount !== toUnits(report.amount, decimals)
  ) {
    return "amount";
  }
  return null;
};

const scaleOf = (amount: string): number => amount.split(".")[1]?.length ?? 0;

/**
 * Whether two reported amounts name the same value, where either may be in
 * display units and the other in the asset's base units — sellers report
 * both, and rows written before reports were normalized hold whichever.
 */
export const sameAmount = (
  a: string,
  b: string,
  decimals: number | null,
): boolean => {
  const scale = Math.max(scaleOf(a), scaleOf(b));
  if (toUnits(a, scale) === toUnits(b, scale)) {
    return true;
  }
  if (!decimals) {
    return false;
  }
  const [wholeA, wholeB] = [toUnits(a, 0), toUnits(b, 0)];
  return (
    (wholeA !== null && wholeA === toUnits(b, decimals)) ||
    (wholeB !== null && wholeB === toUnits(a, decimals))
  );
};
