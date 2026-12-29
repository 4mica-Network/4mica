// Reads X's public API spec to find the tools that need a signed-in user. X's tool list does not say this.

const SPEC_URL = "https://api.x.com/2/openapi.json";
const APP_ONLY_SCHEME = "BearerToken";

interface Operation {
  operationId?: string;
  security?: Record<string, unknown>[];
}

export interface Spec {
  paths: Record<string, Record<string, Operation>>;
}

export async function fetchSpec(): Promise<Spec> {
  const response = await fetch(SPEC_URL, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** Returns the operations that do not accept our app-only token. */
export function signInOperations({ paths }: Spec): Set<string> {
  const operations = Object.values(paths).flatMap((path) =>
    Object.values(path),
  );
  return new Set(operations.filter(needsSignIn).map(keyOfOperation));
}

/** Tools and operations have different name styles: `get_users_me` and `getUsersMe`. */
export function operationKey(name: string): string {
  return name.replaceAll("_", "").toLowerCase();
}

function needsSignIn({ operationId, security }: Operation): boolean {
  if (!operationId || !security?.length) return false;
  return !security.some((scheme) => APP_ONLY_SCHEME in scheme);
}

function keyOfOperation({ operationId = "" }: Operation): string {
  return operationKey(operationId);
}
