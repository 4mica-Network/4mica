import {
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";

const API_KEY_PREFIX = "4mica_sk";
const WEBHOOK_SECRET_PREFIX = "whsec";
const EMAIL_VERIFICATION_PREFIX = "4mica_ev";
const CLI_TOKEN_NAMESPACE = "4mica_cli";

export const CLI_TOKEN_PREFIX = `${CLI_TOKEN_NAMESPACE}_`;

export interface GeneratedSecret {
  plaintext: string;
  hash: string;
  prefix: string;
  last4: string;
}

export const hashSecret = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export const secretMatches = (value: string, hash: string): boolean => {
  const candidate = Buffer.from(hashSecret(value), "hex");
  const expected = Buffer.from(hash, "hex");

  if (candidate.length !== expected.length) {
    return false;
  }

  return timingSafeEqual(candidate, expected);
};

const generate = (namespace: string): GeneratedSecret => {
  const body = randomBytes(32).toString("base64url");
  const plaintext = `${namespace}_${body}`;

  return {
    plaintext,
    hash: hashSecret(plaintext),
    prefix: `${namespace}_${body.slice(0, 4)}`,
    last4: body.slice(-4),
  };
};

export const generateApiKey = (): GeneratedSecret => generate(API_KEY_PREFIX);

export const generateWebhookSecret = (): GeneratedSecret =>
  generate(WEBHOOK_SECRET_PREFIX);

export const generateEmailVerificationToken = (): GeneratedSecret =>
  generate(EMAIL_VERIFICATION_PREFIX);

export const generateWalletNonce = (): string =>
  randomBytes(32).toString("base64url");

export const generateCliToken = (): GeneratedSecret =>
  generate(CLI_TOKEN_NAMESPACE);

export const generateTunnelProbeToken = (): string =>
  randomBytes(32).toString("base64url");

export const generateTunnelLabel = (): string =>
  `t${randomBytes(10).toString("hex")}`;

export const generateDeviceCode = (): string =>
  randomBytes(32).toString("base64url");

const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

export const USER_CODE_LENGTH = 8;

export const generateUserCode = (): string =>
  Array.from(
    { length: USER_CODE_LENGTH },
    () => USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)],
  ).join("");

export const normalizeUserCode = (value: string): string | null => {
  const code = value.toUpperCase().replace(/[^A-Z]/g, "");
  return code.length === USER_CODE_LENGTH &&
    [...code].every((char) => USER_CODE_ALPHABET.includes(char))
    ? code
    : null;
};

export const formatUserCode = (code: string): string =>
  `${code.slice(0, 4)}-${code.slice(4)}`;
