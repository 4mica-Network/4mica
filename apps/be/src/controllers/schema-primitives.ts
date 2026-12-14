import {
  DECIMAL_AMOUNT_PATTERN,
  isHttpsUrl,
  isSingleLine,
  isWebUrl,
  PHONE_PATTERN,
} from "@4mica/rules";
import { isDateOnly, rangeStart } from "@utils/date-range";
import { isPublicHostname } from "@utils/public-host";
import * as v from "valibot";
import { isAddress } from "viem";

export const PaymentNetworkSchema = v.picklist([
  "BASE",
  "BASE_SEPOLIA",
  "ETHEREUM_SEPOLIA",
]);

export const PublicVisibilitySchema = v.picklist([
  "PRIVATE",
  "UNLISTED",
  "PUBLIC",
]);

export const HttpMethodSchema = v.picklist([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);

export const address = v.pipe(
  v.string(),
  v.trim(),
  v.check(
    (value) => isAddress(value, { strict: true }),
    "must be a valid EIP-55 checksummed address",
  ),
  v.transform((value) => value.toLowerCase()),
);

export const singleLine = v.check(
  (value: string) => isSingleLine(value),
  "must be a single line of text",
);

export const normalizeUrl = (value: string): string => new URL(value).href;

/**
 * An http(s) URL and nothing else. `v.url()` alone is only `new URL()`, which
 * happily accepts `javascript:` and `data:` — and these values end up in
 * `href`/`src` attributes, sometimes on another account's screen.
 */
export const webUrl = (max: number) =>
  v.pipe(
    v.string(),
    v.trim(),
    v.maxLength(max),
    v.check(isWebUrl, "must be an http:// or https:// URL"),
    v.transform(normalizeUrl),
    v.maxLength(max),
  );

export const httpsUrl = (max: number) =>
  v.pipe(webUrl(max), v.check(isHttpsUrl, "must be an https URL"));

export const publicHttpsUrl = (max: number) =>
  v.pipe(
    httpsUrl(max),
    v.check(
      (value) => isPublicHostname(new URL(value).hostname),
      "must point to a public host, not a private or local address",
    ),
    v.check((value) => {
      const { username, password } = new URL(value);
      return username === "" && password === "";
    }, "must not contain credentials"),
  );

export const email = (max: number) =>
  v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email(), v.maxLength(max));

export const phoneNumber = v.pipe(
  v.string(),
  v.trim(),
  v.maxLength(20),
  v.regex(PHONE_PATTERN, "must be a valid phone number"),
);

export const decimalAmount = v.pipe(
  v.string(),
  v.trim(),
  v.regex(DECIMAL_AMOUNT_PATTERN, "must be a decimal amount, as a string"),
);

export const couponCode = v.pipe(
  v.string(),
  v.trim(),
  v.toUpperCase(),
  v.minLength(1),
  v.maxLength(64),
  v.regex(/^[A-Z0-9][A-Z0-9_-]*$/, "may use letters, numbers, - and _"),
);

export const positiveDecimalAmount = v.pipe(
  decimalAmount,
  v.check((value) => Number(value) > 0, "must be greater than zero"),
);

export const futureTimestamp = v.pipe(
  v.string(),
  v.isoTimestamp(),
  v.check(
    (value) => new Date(value).getTime() > Date.now(),
    "must be in the future",
  ),
);

export const countryCode = v.pipe(
  v.string(),
  v.trim(),
  v.toUpperCase(),
  v.regex(/^[A-Z]{2}$/, "must be an ISO 3166-1 alpha-2 country code"),
);

export const pastDate = v.pipe(
  v.string(),
  v.trim(),
  v.isoDate("must be a date in YYYY-MM-DD form"),
  v.check(
    (value) => new Date(`${value}T00:00:00Z`).getTime() <= Date.now(),
    "must not be in the future",
  ),
);

export const MAX_INT32 = 2_147_483_647;

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
export const MAX_OFFSET = 10_000;
export const MAX_BATCH_DELETE = 100;

export const positiveInt = (fallback: number, max: number) =>
  v.optional(
    v.pipe(
      v.union([v.string(), v.number()]),
      v.transform(Number),
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(max),
    ),
    fallback,
  );

export const batchDeleteSchema = (what: string) =>
  v.object({
    ids: v.pipe(
      v.array(v.pipe(v.string(), v.uuid(`must be ${what}`))),
      v.minLength(1, "select at least one"),
      v.maxLength(MAX_BATCH_DELETE),
      v.transform((ids) => [...new Set(ids)]),
    ),
  });

const ISO_INSTANT =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/;

const isRealInstant = (value: string): boolean => {
  const date = rangeStart(value);
  if (Number.isNaN(date.getTime())) {
    return false;
  }
  return !isDateOnly(value) || date.toISOString().slice(0, 10) === value;
};

export const isoInstant = v.pipe(
  v.string(),
  v.trim(),
  v.regex(ISO_INSTANT, "must be an ISO 8601 date or timestamp"),
  v.check(isRealInstant, "must be a real date"),
);
