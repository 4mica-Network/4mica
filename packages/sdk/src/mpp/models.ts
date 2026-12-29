import { keccak256, stringToHex } from "viem";
import { MppError, X402Error } from "@/errors";
import type { PaymentRequest, ValidationRequirement } from "@/models";
import { isRecord } from "@/serde";
import { normalizeAddress, parseU256 } from "@/utils";
import {
  type PaymentRequirementsExtra,
  validationFromExtra,
} from "@/x402/models";

export const MPP_METHOD_CLEARING = "clearing";
export const MPP_METHOD_CREDIT = "credit";
export const MPP_INTENT_CHARGE = "charge";
export const MPP_CREDENTIAL_META = "org.paymentauth/credential";
export const MPP_RECEIPT_META = "org.paymentauth/receipt";
export const MPP_PAYMENT_REQUIRED_META = "org.paymentauth/payment-required";

export interface MppChallenge {
  id: string;
  realm: string;
  method: string;
  intent: string;
  request: Record<string, unknown>;
  expires?: string;
  header?: string;
  echo: Record<string, unknown>;
}

export interface CreditCharge {
  chainId: number;
  network: string;
  asset: string;
  amount: bigint;
  recipient: string;
  validation?: ValidationRequirement;
}

export interface CreditChargePayload {
  payment: Record<string, unknown>;
  signature: string;
}

export interface MppCredential {
  challenge: Record<string, unknown>;
  payload: CreditChargePayload;
  source: string;
}

export interface MppSignedCharge {
  credential: MppCredential;
  header: string;
  request: PaymentRequest;
  reqId: bigint;
}

export interface MppReceipt {
  method: string;
  reference: string;
  status: string;
  timestamp: string;
  [key: string]: unknown;
}

export function isCreditCharge(challenge: MppChallenge): boolean {
  return (
    (challenge.method === MPP_METHOD_CLEARING ||
      challenge.method === MPP_METHOD_CREDIT) &&
    challenge.intent === MPP_INTENT_CHARGE
  );
}

export function isExpired(challenge: MppChallenge, now = Date.now()): boolean {
  if (challenge.expires === undefined) return false;
  const expires = Date.parse(challenge.expires);
  return Number.isNaN(expires) || expires <= now;
}

export function creditCharge(challenge: MppChallenge): CreditCharge {
  if (!isCreditCharge(challenge)) {
    throw new MppError(
      `not a ${MPP_METHOD_CLEARING}/${MPP_INTENT_CHARGE} challenge: ` +
        `${challenge.method}/${challenge.intent}`,
    );
  }
  const { amount, currency, recipient, methodDetails } = challenge.request;
  const details = isRecord(methodDetails) ? methodDetails : {};
  const chainId = details.chainId;
  if (typeof chainId !== "number" || !Number.isSafeInteger(chainId)) {
    throw new MppError("challenge request is missing methodDetails.chainId");
  }
  if (
    typeof amount !== "string" ||
    typeof currency !== "string" ||
    typeof recipient !== "string"
  ) {
    throw new MppError(
      "challenge request needs amount, currency and recipient",
    );
  }
  try {
    return {
      chainId,
      network: `eip155:${chainId}`,
      asset: normalizeAddress(currency.trim()),
      amount: parseU256(amount),
      recipient: normalizeAddress(recipient.trim()),
      validation: validationFromExtra({
        validation: details.validation,
      } as PaymentRequirementsExtra),
    };
  } catch (err) {
    if (err instanceof X402Error) {
      throw new MppError(
        err.message.replace("extra.validation", "methodDetails.validation"),
      );
    }
    throw new MppError(
      `invalid challenge request: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function creditReqId(
  challenge: Pick<MppChallenge, "id" | "realm">,
): bigint {
  return BigInt(
    keccak256(stringToHex(JSON.stringify([challenge.id, challenge.realm]))),
  );
}
