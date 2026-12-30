import type { Network, PaymentPayload, PaymentRequirements } from "@4mica/x402";
import { FourMicaEvmScheme as FourMicaPayer } from "@4mica/x402/client";
import {
  FourMicaEvmScheme,
  FourMicaFacilitatorClient,
  x402ResourceServer,
} from "@4mica/x402/server";
import type { SettleResponse } from "@x402/core/types";
import { MCP_PAYMENT_RESPONSE_META_KEY } from "@x402/mcp";
import { getAddress, isAddress } from "viem";
import type { Config } from "./config.js";

export type RefundOutcome =
  | { status: "paid" }
  /** Nothing was paid; a new refund may be signed. */
  | { status: "refused"; reason: string }
  /** It may have been paid; only the same refund may be resent. */
  | { status: "unknown"; reason: string };

export interface Billing {
  readonly server: x402ResourceServer;
  /** `micros` micro-USD in the payment asset's units. */
  amount(micros: number): string;
  cap(micros: number): PaymentRequirements;
  signRefund(
    cap: PaymentRequirements,
    buyer: string,
    amount: bigint,
  ): Promise<PaymentPayload>;
  /** Throws when the facilitator can't be reached. */
  sendRefund(refund: PaymentPayload): Promise<RefundOutcome>;
}

export class FourMicaBilling implements Billing {
  private constructor(
    readonly server: x402ResourceServer,
    private readonly facilitator: FourMicaFacilitatorClient,
    private readonly perDollar: PaymentRequirements,
    private readonly refunder: FourMicaPayer,
    private readonly name: string,
  ) {}

  /** `name` is used in the refund's resource url: `mcp://<name>/refund`. */
  static async create(name: string, config: Config): Promise<FourMicaBilling> {
    const coreUrls = config.CORE_URL
      ? { [config.network]: config.CORE_URL }
      : undefined;
    const facilitator = new FourMicaFacilitatorClient(
      config.FACILITATOR_URL ? { url: config.FACILITATOR_URL } : undefined,
    );
    const server = new x402ResourceServer(facilitator).register(
      config.network,
      new FourMicaEvmScheme(coreUrls ? { coreUrls } : {}),
    );
    await server.initialize();
    const perDollar = await perDollarRequirements(
      server,
      config.network,
      config.signer.address,
      config.CORE_URL,
    );
    const refunder = await FourMicaPayer.create(config.signer, {
      networks: [config.network],
      ...(coreUrls ? { coreUrls } : {}),
    });
    return new FourMicaBilling(server, facilitator, perDollar, refunder, name);
  }

  amount(micros: number): string {
    return amountOf(this.perDollar, micros);
  }

  cap(micros: number): PaymentRequirements {
    return { ...this.perDollar, amount: this.amount(micros) };
  }

  async signRefund(
    cap: PaymentRequirements,
    buyer: string,
    amount: bigint,
  ): Promise<PaymentPayload> {
    const requirements = { ...cap, payTo: buyer, amount: amount.toString() };
    const signed = await this.refunder.createPaymentPayload(2, requirements);
    return {
      x402Version: 2,
      resource: {
        url: `mcp://${this.name}/refund`,
        description: "unused cap",
        mimeType: "",
      },
      accepted: requirements,
      payload: signed.payload,
    };
  }

  async sendRefund(refund: PaymentPayload): Promise<RefundOutcome> {
    const settled = await this.facilitator.settle(refund, refund.accepted);
    if (settled.success) return { status: "paid" };
    const reason = settled.errorReason ?? "settle_failed";
    if (mayHaveIssued(settled)) return { status: "unknown", reason };
    // Fixes what core refused it for (a checkpoint, a stale cycle) so the next refund can pass.
    await this.refunder
      .recover(refund.accepted, settled)
      .catch((error) => console.error("refund recovery failed:", error));
    return { status: "refused", reason };
  }
}

/** $1 in the payment asset, settled up front: verifying can't tell whether core will pay. */
export async function perDollarRequirements(
  server: x402ResourceServer,
  network: Network,
  payTo: string,
  coreUrl?: string,
): Promise<PaymentRequirements> {
  const [perDollar] = await server.buildPaymentRequirements({
    scheme: "4mica-credit",
    network,
    payTo,
    price: "$1",
    // Firecrawl's scrape is the slowest call. It can take 300 s.
    maxTimeoutSeconds: 600,
    extra: { paymentFlow: "upfront", ...(coreUrl ? { rpcUrl: coreUrl } : {}) },
  });
  if (!perDollar)
    throw new Error(`no 4mica-credit requirements for ${network}`);
  return perDollar;
}

/** Core wasn't reached, or failed after it was asked: the guarantee may exist. */
function mayHaveIssued(settled: SettleResponse): boolean {
  const extra = settled.extra as { retryable?: boolean } | undefined;
  return (
    extra?.retryable === true ||
    settled.errorReason === "unexpected_settle_error"
  );
}

/** Rounds down. */
export function amountOf(
  perDollar: PaymentRequirements,
  micros: number,
): string {
  return ((BigInt(perDollar.amount) * BigInt(micros)) / 1_000_000n).toString();
}

export function refundFor(cap: PaymentRequirements, used: string): bigint {
  const capAmount = BigInt(cap.amount);
  return BigInt(used) < capAmount ? capAmount - BigInt(used) : 0n;
}

/** The address the 4mica payment in `_meta` was signed for. */
export function payerOf(
  meta: Record<string, unknown> | undefined,
): string | undefined {
  const payment = meta?.["x402/payment"] as {
    payload?: { payload?: Record<string, unknown> };
  };
  const address = payment?.payload?.payload?.user_address;
  return typeof address === "string" && isAddress(address)
    ? getAddress(address)
    : undefined;
}

/** True if the buyer paid, even if the call failed after that. */
export function isCharged(result: {
  _meta?: Record<string, unknown>;
}): boolean {
  const settlement = result._meta?.[MCP_PAYMENT_RESPONSE_META_KEY] as
    | SettleResponse
    | undefined;
  return settlement?.success === true;
}
