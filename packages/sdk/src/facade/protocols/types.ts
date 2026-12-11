import type { Client } from "@/client";
import type { PaymentRefusal } from "@/x402/recovery";

/** One payment option from a 402, independent of the protocol's wire format. */
export interface PaymentTerms {
  protocol: string;
  /** CAIP-2 id. */
  network: string;
  asset: string;
  amount: bigint;
  payTo: string;
  /** Adapter-private, handed back to `pay`. */
  offer: unknown;
}

/** A signed payment: the headers to add to the retried request. */
export interface PaymentAttempt {
  headers: Record<string, string>;
  /** The payment's request id. Pass it back to `pay` to sign a replacement with the same id. */
  reqId?: bigint;
}

export interface PaymentProtocol {
  readonly name: string;
  /** Empty when the 402 is not this protocol's. Receives a clone. */
  terms(response: Response): Promise<PaymentTerms[]>;
  pay(
    terms: PaymentTerms,
    client: Client,
    options?: { reqId?: bigint },
  ): Promise<PaymentAttempt>;
  /** Whether the seller took the payment; `undefined` when it does not say. */
  settled(response: Response): boolean | undefined;
  /** The seller's reason for refusing a payment, read from its 402; `undefined` if it gives none. */
  refusal?(response: Response): PaymentRefusal | undefined;
}
