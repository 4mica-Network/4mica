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

/** Checks the request's sign-in, if it has one. */
export async function signedInWallet(
  { headers }: SignedRequest,
  site: URL,
): Promise<Identity> {
  const header =
    typeof headers.get === "function"
      ? (headers as Headers).get(SIGN_IN_HEADER)
      : (headers as Record<string, unknown>)[SIGN_IN_HEADER];
  if (!header) return {};
  try {
    const message = parseSIWxHeader(String(header));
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
