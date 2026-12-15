import {
  asError,
  type Identity,
  type SignedRequest,
  signedInWallet,
} from "./identify";
import { memoryStore, type QuoteStore } from "./store";

export interface QuoteOptions {
  /** This API's public url. A sign-in made for another site is refused. */
  origin: string;
  /** Share of the full price for the next unit: 0 is free, 0.5 is half. */
  rate: (call: { used: number; address: string }) => number;
  /**
   * Runs before a signed-in wallet's claim. Throw to refuse it: it pays full
   * price. Return an id, such as the user's, to count by it and not by wallet.
   */
  preClaim?: (
    claim: Claim,
  ) =>
    | string
    | number
    | void
    | Promise<void>
    | Promise<string | number | undefined>;
  /** When counts start again, in UTC. Default: never. */
  period?: "day" | "month";
  /** Default: in memory. */
  store?: QuoteStore;
}

export interface Charge {
  /** Full price of one unit, in the asset's base units. */
  price: bigint;
  /** Units in this request, such as the calls in a batch. Default: 1, at most a million. */
  units?: number;
}

export interface Claim extends Required<Charge> {
  address: string;
  request: SignedRequest;
}

export interface Quote extends Identity {
  /** What to charge for the whole request; `0n` is free. */
  price: bigint;
  /** Units claimed before this request. Absent if it was not counted. */
  used?: number;
  /** Why it is at full price: a bad sign-in, or what `preClaim` threw. */
  refused?: Error;
  /** Gives the claimed units back. Call it when you did not serve the request. */
  release(): Promise<void>;
}

export interface Quotes {
  /** Who is calling. Counts nothing. */
  identify(request: SignedRequest): Promise<Identity>;
  /** Counts the request and prices it for this wallet. */
  claim(request: SignedRequest, charge: Charge): Promise<Quote>;
}

/** Rates are rounded to a millionth. Not the token's decimals. */
const RATE_PRECISION = 1_000_000;

/** Each unit is priced on its own, so a huge count would block the server. */
const MAX_UNITS = 1_000_000;

export function createQuote(options: QuoteOptions): Quotes {
  const { rate, preClaim, period, store = memoryStore() } = options;
  const site = new URL(options.origin);
  if (!/^https?:$/.test(site.protocol)) {
    throw new TypeError(`origin must be an http(s) url, got ${options.origin}`);
  }
  const identify = (request: SignedRequest) => signedInWallet(request, site);

  const claim = async (
    request: SignedRequest,
    { price, units = 1 }: Charge,
  ): Promise<Quote> => {
    if (!Number.isInteger(units) || units < 1 || units > MAX_UNITS) {
      throw new RangeError(
        `units must be an integer from 1 to ${MAX_UNITS}, got ${units}`,
      );
    }
    const fullPrice = {
      price: price * BigInt(units),
      release: async () => {},
    };
    const { address, refused } = await identify(request);
    if (!address) return { ...fullPrice, refused };
    let id: unknown;
    try {
      id = await preClaim?.({ address, request, price, units });
    } catch (error) {
      return { ...fullPrice, address, refused: asError(error) };
    }

    const { name, endsAt } = periodAt(new Date(), period);
    const key = `${name}:${countBy(id, address)}`;
    const used = (await store.add(key, units, endsAt)) - units;
    let released: Promise<void> | undefined;
    const release = () => {
      released ??= store.add(key, -units, endsAt).then(
        () => {},
        (error) => {
          released = undefined; // so it can be tried again
          throw error;
        },
      );
      return released;
    };

    try {
      let totalRate = 0n;
      for (let i = 0; i < units; i += 1) {
        totalRate += scaled(rate({ used: used + i, address }));
      }
      return {
        address,
        price: divideUp(price * totalRate, BigInt(RATE_PRECISION)),
        used,
        release,
      };
    } catch (error) {
      await release().catch(() => {});
      throw error;
    }
  };

  return { identify, claim };
}

function countBy(id: unknown, address: string): string {
  if (id === undefined || id === "") return address;
  if (typeof id === "string" || Number.isSafeInteger(id)) return String(id);
  // Anything else, such as a user object, would give every buyer one count.
  throw new TypeError("preClaim must return a string, an integer or nothing");
}

function scaled(rate: number): bigint {
  if (!Number.isFinite(rate) || rate < 0) {
    throw new RangeError(`rate must return 0 or more, got ${rate}`);
  }
  if (rate === 0) return 0n;
  return BigInt(Math.max(1, Math.round(rate * RATE_PRECISION)));
}

/** Rounds up, so that only a rate of 0 is free. */
function divideUp(value: bigint, by: bigint): bigint {
  return (value + by - 1n) / by;
}

function periodAt(
  now: Date,
  period: QuoteOptions["period"],
): { name: string; endsAt?: number } {
  const [year, month, day] = [
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  ];
  const iso = now.toISOString();
  switch (period) {
    case "day":
      return { name: iso.slice(0, 10), endsAt: Date.UTC(year, month, day + 1) };
    case "month":
      return { name: iso.slice(0, 7), endsAt: Date.UTC(year, month + 1) };
    default:
      return { name: "all" };
  }
}
