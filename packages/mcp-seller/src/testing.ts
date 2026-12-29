import { SupportedTokensResponse } from "@4mica/sdk";
import type { Network, PaymentPayload, PaymentRequirements } from "@4mica/x402";
import { FourMicaEvmScheme, x402ResourceServer } from "@4mica/x402/server";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { FacilitatorClient } from "@x402/core/server";
import { createx402MCPClient } from "@x402/mcp";
import { vi } from "vitest";
import {
  amountOf,
  type Billing,
  perDollarRequirements,
  type RefundOutcome,
} from "./billing.js";
import type { ProxyCall, ProxyResult } from "./proxy.js";

export const NETWORK: Network = "eip155:84532";
const USDC = "0x2222222222222222222222222222222222222222";
const SELLER = "0x5555555555555555555555555555555555555555";
export const BUYER = "0x1111111111111111111111111111111111111111";

export type Answer = Omit<ProxyResult, "invocationId">;

/** Connects a real x402 client to the seller in memory. The facilitator and the proxy are fake. */
export async function connectBuyer<
  Seller extends { mcpServer(): Pick<McpServer, "connect"> },
>(
  proxy: (call: ProxyCall) => Answer,
  createSeller: (
    billing: Billing,
    callProxy: (call: ProxyCall) => Promise<ProxyResult>,
  ) => Seller,
) {
  vi.spyOn(
    FourMicaEvmScheme as unknown as {
      loadSupportedTokens: () => Promise<SupportedTokensResponse>;
    },
    "loadSupportedTokens",
  ).mockResolvedValue(
    new SupportedTokensResponse(84532, [
      { symbol: "USDC", address: USDC, decimals: 6 },
    ]),
  );
  // Records the order, so tests can check that payment comes before the provider call.
  const steps: string[] = [];
  const settle = vi.fn(async () => {
    steps.push("settle");
    return {
      success: true,
      transaction: "0xabc",
      network: NETWORK,
      payer: BUYER,
    };
  });
  const facilitator: FacilitatorClient = {
    getSupported: async () => ({
      kinds: [{ x402Version: 2, scheme: "4mica-credit", network: NETWORK }],
      extensions: [],
      signers: {},
    }),
    verify: async () => ({ isValid: true, payer: BUYER }),
    settle,
  };
  const server = new x402ResourceServer(facilitator).register(
    NETWORK,
    new FourMicaEvmScheme(),
  );
  await server.initialize();
  const perDollar = await perDollarRequirements(server, NETWORK, SELLER);

  const signRefund = vi.fn(
    async (cap: PaymentRequirements, buyer: string, amount: bigint) =>
      ({
        x402Version: 2,
        resource: {
          url: "mcp://seller/refund",
          description: "",
          mimeType: "",
        },
        accepted: { ...cap, payTo: buyer, amount: amount.toString() },
        payload: {},
      }) satisfies PaymentPayload,
  );
  const sendRefund = vi.fn(
    async (_refund: PaymentPayload): Promise<RefundOutcome> => ({
      status: "paid",
    }),
  );
  const billing: Billing = {
    server,
    amount: (micros) => amountOf(perDollar, micros),
    cap: (micros) => ({ ...perDollar, amount: amountOf(perDollar, micros) }),
    signRefund,
    sendRefund,
  };
  const calls: ProxyCall[] = [];
  const seller = createSeller(billing, async (call) => {
    steps.push(`${call.method} ${call.path}`);
    calls.push(call);
    return { invocationId: `call-${calls.length}`, ...proxy(call) };
  });
  const mcp = seller.mcpServer();

  const client = createx402MCPClient({
    name: "buyer",
    version: "0.0.0",
    // The fake scheme names no default asset for the spend caps to price.
    spendControls: false,
    schemes: [
      {
        network: NETWORK,
        client: {
          scheme: "4mica-credit",
          createPaymentPayload: async (x402Version) => ({
            x402Version,
            payload: { signature: "0x", payload: { user_address: BUYER } },
          }),
        },
      },
    ],
  });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverSide);
  await client.connect(clientSide);
  return {
    client,
    steps,
    settle,
    signRefund,
    sendRefund,
    calls,
    seller,
  };
}

/** Returns each refund as `<buyer> <amount>`. */
export const signed = (signRefund: { mock: { calls: unknown[][] } }) =>
  signRefund.mock.calls.map(([, buyer, amount]) => `${buyer} ${amount}`);
