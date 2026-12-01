import { findPaymentAsset, type PaymentNetwork } from "@4mica/rules";

export const PLACEHOLDER = {
  baseUrl: "https://api.example.com",
  agentWallet: "0xYourAgentWallet",
  endpointUrl: "<endpoint.url from the listing data>",
} as const;

const NATIVE_ASSET = "0x0000000000000000000000000000000000000000";

export const toBaseUnits = (
  amount: string,
  decimals: number,
): string | null => {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!match) {
    return null;
  }
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  if (fraction.length > decimals) {
    return null;
  }
  return (
    BigInt(match[1]) * 10n ** BigInt(decimals) +
    BigInt(fraction.padEnd(decimals, "0") || "0")
  ).toString();
};

export const commentLine = (parts: (string | null)[], prefix = "//"): string =>
  `${prefix} ${parts
    .filter((part): part is string => part !== null)
    .map(singleLine)
    .join(" · ")}`;

export const singleLine = (value: string): string =>
  value.replace(/[\p{Cc}\u2028\u2029]+/gu, " ");

export const codeString = (value: string): string => JSON.stringify(value);

export const shellQuote = (value: string): string =>
  `'${value.replaceAll("'", `'\\''`)}'`;

export interface CurlHandshakeInput {
  method: string;
  url: string;
  network: PaymentNetwork;
  caip2: string;
  payTo: string;
  assetAddress: string | null;
  priceAmount: string | null;
}

export const buildCurlHandshake = ({
  method,
  url,
  network,
  caip2,
  payTo,
  assetAddress,
  priceAmount,
}: CurlHandshakeInput): string => {
  const decimals = findPaymentAsset(network, assetAddress)?.decimals;
  const amount =
    priceAmount === null || decimals === undefined
      ? null
      : toBaseUnits(priceAmount, decimals);

  return `# 1. An unpaid request answers 402. The payment requirements travel
#    base64-encoded in its PAYMENT-REQUIRED header.
curl -i -X ${method} ${shellQuote(url)}

# PAYMENT-REQUIRED decodes to:
# {
#   "x402Version": 2,
#   "accepts": [
#     {
#       "scheme": "4mica-credit",
#       "network": "${caip2}",
#       "payTo": "${payTo}",
#       "asset": "${assetAddress ?? NATIVE_ASSET}"${
    amount === null ? "" : `,\n#       "amount": "${amount}"`
  }
#     }
#   ]
# }
# The zero address is the chain's native asset. "amount" is in the asset's
# base units.

# 2. Sign a guarantee for those requirements, then retry with the header.
#    The paid response carries the settled payment in PAYMENT-RESPONSE.
#    The SDK does steps 1 and 2 for you — this is the wire format.
curl -X ${method} ${shellQuote(url)} \\
  -H "PAYMENT-SIGNATURE: $PAYMENT_HEADER"`;
};
