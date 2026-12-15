import type { Account } from "viem";
import { buildSiweMessage } from "@/auth";
import { ConfigError, SigningError } from "@/errors";
import { normalizeAddress, randomU256 } from "@/utils";
import { utf8ToBase64 } from "@/x402/base64";

/** Header of x402's Sign-In-With-X extension. */
export const SIGN_IN_HEADER = "SIGN-IN-WITH-X";

/** How long x402 sellers accept a signature. */
const LIFETIME_MS = 5 * 60_000;
/** Sellers refuse a future date, so allow for a fast local clock. */
const BACKDATE_MS = 30_000;
/** Renew this long before expiry. */
const MARGIN_MS = 30_000;

function siteOf(url: string): URL {
  let site: URL | undefined;
  try {
    site = new URL(url);
  } catch {}
  if (!site || !/^https?:$/.test(site.protocol)) {
    throw new ConfigError(`cannot sign in to "${url}": not an http(s) url`);
  }
  return site;
}

/**
 * Signs a `SIGN-IN-WITH-X` value for the site at `url`. Not a payment.
 *
 * @param network CAIP-2 chain named in the message.
 */
export async function signInHeader(
  signer: Account,
  url: string,
  network = "eip155:1",
): Promise<string> {
  const site = siteOf(url);
  if (!signer.signMessage) {
    throw new SigningError("signMessage is not supported for this account");
  }
  const issuedAt = Date.now() - BACKDATE_MS;
  const fields = {
    domain: site.host,
    address: normalizeAddress(signer.address),
    statement: "Sign in with this wallet. This is not a payment.",
    uri: site.origin,
    nonce: randomU256().toString(16),
    issuedAt: new Date(issuedAt).toISOString(),
  };
  const expirationTime = new Date(issuedAt + LIFETIME_MS).toISOString();
  const signature = await signer.signMessage({
    message: buildSiweMessage({
      ...fields,
      chainId: network.replace(/^eip155:/, ""),
      expiration: expirationTime,
    }),
  });
  return utf8ToBase64(
    JSON.stringify({
      ...fields,
      version: "1",
      chainId: network,
      type: "eip191",
      expirationTime,
      signature,
    }),
  );
}

/** Caches one signature per site until it is about to expire. */
export class SignIns {
  private readonly headers = new Map<
    string,
    { value: Promise<string>; until: number }
  >();

  constructor(private readonly signer: Account) {}

  async headerFor(url: string, network: string): Promise<string> {
    const { origin } = siteOf(url);
    for (const [site, { until }] of this.headers) {
      if (until <= Date.now()) this.headers.delete(site);
    }
    const known = this.headers.get(origin);
    if (known) return known.value;

    // Cache the promise, so concurrent requests share one signature.
    const entry = {
      value: signInHeader(this.signer, origin, network),
      until: Date.now() + LIFETIME_MS - BACKDATE_MS - MARGIN_MS,
    };
    this.headers.set(origin, entry);
    entry.value.catch(() => {
      if (this.headers.get(origin) === entry) this.headers.delete(origin);
    });
    return entry.value;
  }
}
