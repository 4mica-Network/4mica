// Example buyer for testing the seller by hand. It pays for one user lookup, which costs $0.01 on X.

import "dotenv/config";
import type { Network } from "@4mica/x402";
import { FourMicaEvmScheme } from "@4mica/x402/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createx402MCPClient } from "@x402/mcp";
import { privateKeyToAccount } from "viem/accounts";

const key = process.env.BUYER_PRIVATE_KEY;
if (!key?.startsWith("0x")) throw new Error("BUYER_PRIVATE_KEY is not set");
const network = (process.env.NETWORK || "eip155:84532") as Network;
const coreUrl = process.env.CORE_URL || undefined;
const sellerUrl = process.env.SELLER_URL || "http://127.0.0.1:3021/mcp";
const username = process.env.X_USERNAME || "XDevelopers";

const scheme = await FourMicaEvmScheme.create(
  privateKeyToAccount(key as `0x${string}`),
  {
    networks: [network],
    ...(coreUrl ? { coreUrls: { [network]: coreUrl } } : {}),
  },
);
const client = createx402MCPClient({
  name: "x-buyer",
  version: "0.0.0",
  schemes: [{ network, client: scheme }],
  onPaymentRequested: ({ toolName, paymentRequired }) => {
    console.log(
      `${toolName}: paying a cap of ${paymentRequired.accepts[0]?.amount}`,
    );
    return true;
  },
});
// The cost is in `_meta`. `callTool` does not return `_meta`, so read it here.
client.onAfterPayment(async ({ result }) => {
  console.log(result._meta?.["4mica/charge"]);
});
await client.connect(new StreamableHTTPClientTransport(new URL(sellerUrl)));

const { tools } = await client.listTools();
console.log("tools:", tools.map((tool) => tool.name).join(", "));

const result = await client.callTool("get_users_by_username", { username });
console.log(
  `get_users_by_username: ${result.isError ? "error" : "ok"}, paid ${result.paymentMade}, settled ${result.paymentResponse?.success ?? "-"}`,
);
console.log(JSON.stringify(result, null, 2));
await client.close();
