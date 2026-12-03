import type { Client } from "@/client";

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

/** A payment scheme over plain objects; a `PaymentTransport` carries them. */
export interface PaymentProtocol {
  readonly name: string;
  /** The payment options in a payment request; empty when it is not this protocol's. */
  terms(required: unknown): PaymentTerms[];
  /** Signs a payment for `terms`, for the transport to send back. */
  pay(terms: PaymentTerms, client: Client): Promise<unknown>;
  /** Whether the seller's report says it took the payment; `undefined` when it does not say. */
  settled(report: unknown): boolean | undefined;
}

/** Where a payment request, a payment and the seller's report travel in one kind of call. */
export interface PaymentTransport<Call, Answer> {
  /** The payment request in `answer`; `undefined` when it does not ask to be paid. */
  required(answer: Answer): Promise<unknown>;
  /** Returns a copy of `call` with `payment` attached. */
  attach(call: Call, payment: unknown): Call;
  /** The seller's report on the payment, if `answer` carries one. */
  report(answer: Answer): unknown;
  /** Whether `answer` is a success (HTTP 2xx, a tool result that is not an error); with no report, a success counts as paid. */
  delivered(answer: Answer): boolean;
}
