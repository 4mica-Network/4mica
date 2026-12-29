import { MppError } from "@/errors";
import type { MppChallenge, MppCredential, MppReceipt } from "@/mpp/models";
import { isRecord } from "@/serde";
import { base64ToUtf8, utf8ToBase64 } from "@/x402/base64";

const TOKEN = "[!#$%&'*+\\-.^_`|~0-9A-Za-z]+";
const SCHEME = new RegExp(`^(${TOKEN})(?:[ \\t]+(.*))?$`, "s");
const PARAM = new RegExp(`^(${TOKEN})[ \\t]*=[ \\t]*(.*)$`, "s");
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const ECHOED = [
  "id",
  "realm",
  "method",
  "intent",
  "request",
  "description",
  "digest",
  "expires",
  "header",
  "opaque",
] as const;

export function base64UrlToUtf8(text: string): string {
  const padded = text.padEnd(Math.ceil(text.length / 4) * 4, "=");
  return base64ToUtf8(padded.replace(/-/g, "+").replace(/_/g, "/"));
}

export function utf8ToBase64Url(text: string): string {
  return utf8ToBase64(text)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function splitOutsideQuotes(header: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i <= header.length; i += 1) {
    const char = header[i];
    if (quoted) {
      if (char === "\\") i += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') {
      quoted = true;
    } else if (char === "," || i === header.length) {
      parts.push(header.slice(start, i).trim());
      start = i + 1;
    }
  }
  return parts.filter(Boolean);
}

function unquote(value: string): string | undefined {
  if (!value.startsWith('"')) return value;
  if (value.length < 2 || !value.endsWith('"')) return undefined;
  return value.slice(1, -1).replace(/\\(.)/gs, "$1");
}

function fromParams(params: Map<string, string>): MppChallenge | undefined {
  const id = params.get("id");
  const realm = params.get("realm");
  const method = params.get("method");
  const intent = params.get("intent");
  const encoded = params.get("request");
  if (!id || realm === undefined || !method || !intent || !encoded) {
    return undefined;
  }
  if (!BASE64URL.test(encoded)) return undefined;
  let request: unknown;
  try {
    request = JSON.parse(base64UrlToUtf8(encoded));
  } catch {
    return undefined;
  }
  if (!isRecord(request)) return undefined;
  const echo: Record<string, unknown> = {};
  for (const key of ECHOED) {
    const value = params.get(key);
    if (value !== undefined) echo[key] = value;
  }
  return {
    id,
    realm,
    method,
    intent,
    request,
    expires: params.get("expires"),
    header: params.get("header"),
    echo,
  };
}

export function parseChallenges(header: string): MppChallenge[] {
  const groups: { params: Map<string, string>; valid: boolean }[] = [];
  let current: (typeof groups)[number] | undefined;
  for (const part of splitOutsideQuotes(header)) {
    let param = PARAM.exec(part);
    if (!param) {
      const scheme = SCHEME.exec(part);
      current =
        scheme?.[1]?.toLowerCase() === "payment"
          ? { params: new Map(), valid: true }
          : undefined;
      if (current) groups.push(current);
      param = scheme?.[2] ? PARAM.exec(scheme[2]) : null;
      if (!param) continue;
    }
    if (!current) continue;
    const key = (param[1] as string).toLowerCase();
    const value = unquote((param[2] as string).trim());
    if (value === undefined || current.params.has(key)) current.valid = false;
    else current.params.set(key, value);
  }
  return groups.flatMap((group) => {
    const challenge = group.valid ? fromParams(group.params) : undefined;
    return challenge ? [challenge] : [];
  });
}

export function challengeFromObject(raw: unknown): MppChallenge | undefined {
  if (!isRecord(raw) || !isRecord(raw.request)) return undefined;
  const { id, realm, method, intent, expires, header } = raw;
  if (
    typeof id !== "string" ||
    typeof realm !== "string" ||
    typeof method !== "string" ||
    typeof intent !== "string"
  ) {
    return undefined;
  }
  return {
    id,
    realm,
    method,
    intent,
    request: raw.request,
    expires: typeof expires === "string" ? expires : undefined,
    header: typeof header === "string" ? header : undefined,
    echo: raw,
  };
}

export function serializeCredential(credential: MppCredential): string {
  return `Payment ${utf8ToBase64Url(JSON.stringify(credential))}`;
}

export function parseReceipt(header: string): MppReceipt {
  let receipt: unknown;
  try {
    receipt = JSON.parse(base64UrlToUtf8(header.trim()));
  } catch (err) {
    throw new MppError(`invalid payment receipt: ${String(err)}`);
  }
  if (!isRecord(receipt)) throw new MppError("invalid payment receipt");
  return receipt as MppReceipt;
}
