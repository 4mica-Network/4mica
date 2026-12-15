import {
  parseSIWxHeader,
  validateSIWxMessage,
  verifySIWxSignature,
} from "@x402/extensions/sign-in-with-x";
import { getAddress, isAddress } from "viem";

const SIGN_IN_HEADER = "sign-in-with-x";

/** An Express, Fastify, Node or Fetch request. */
export interface SignedRequest {
  headers: Headers | Record<string, string | string[] | undefined>;
}

export interface Identity {
  /** The wallet that signed in. */
  address?: string;
  /** Why a sign-in was refused. */
  refused?: Error;
}

export const asError = (error: unknown) =>
  error instanceof Error ? error : new Error(String(error));

function signInValue(headers: SignedRequest["headers"]): string | undefined {
  if (typeof headers.get === "function") {
    return (headers as Headers).get(SIGN_IN_HEADER) ?? undefined;
  }
  const named = Object.entries(headers).find(
    ([name]) => name.toLowerCase() === SIGN_IN_HEADER,
  );
  const value = named?.[1];
  return Array.isArray(value) ? value[0] : value;
}

/** Checks the request's sign-in, if it has one. */
export async function signedInWallet(
  { headers }: SignedRequest,
  site: URL,
): Promise<Identity> {
  const header = signInValue(headers);
  if (!header) return {};
  try {
    const message = parseSIWxHeader(header);
    const valid = await validateSIWxMessage(message, site);
    if (!valid.isValid) return { refused: new Error(valid.invalidMessage) };
    const signed = await verifySIWxSignature(message);
    if (!signed.isValid) return { refused: new Error(signed.invalidMessage) };
    const { address } = message;
    // One spelling per wallet, or it would get one count per spelling.
    const isEvm = isAddress(address, { strict: false });
    return { address: isEvm ? getAddress(address) : address };
  } catch (error) {
    return { refused: asError(error) };
  }
}
