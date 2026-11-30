import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  link,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { execa } from "execa";
import { configError } from "../errors.js";
import { debug, warning } from "../ui/log.js";

export type Storage = "keychain" | "file";

export type SessionKind = "DEVICE" | "TOKEN";

interface Entry {
  origin: string;
  storage: Storage;
  kind?: SessionKind;
  token?: string;
}

export interface Stored {
  token: string;
  storage: Storage;
  kind?: SessionKind;
}

export type CredentialResult =
  | { status: "found"; credential: Stored }
  | { status: "missing" }
  | { status: "unavailable"; reason: string };

type KeychainRead =
  | { status: "found"; token: string }
  | { status: "missing" }
  | { status: "unavailable"; reason: string };

const SERVICE = "4mica-cli";
const TOOL_TIMEOUT_MS = 5000;
const TOKEN = /^[A-Za-z0-9_-]+$/;
const MACOS_NOT_FOUND = 44;

const LOCK_WAIT_MS = 45_000;
const LOCK_STALE_MS = 20_000;
const LOCK_HEARTBEAT_MS = 5000;

export const credentialsDir = (configDir: string) =>
  join(configDir, "credentials");

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

export const credentialsFile = (configDir: string, origin: string) =>
  join(credentialsDir(configDir), `${digest(origin)}.json`);

/**
 * The keychain is shared by every config dir on the machine, so its entry is
 * named for the config dir as well as the platform: a sign-in made with
 * another XDG_CONFIG_HOME must neither overwrite nor delete this one.
 */
export const keychainAccount = (configDir: string, origin: string) =>
  `${origin}#${digest(resolve(configDir))}`;

interface Keychain {
  name: string;
  read(account: string): Promise<KeychainRead>;
  write(account: string, token: string): Promise<void>;
  remove(account: string): Promise<void>;
}

interface ToolResult {
  exitCode?: number;
  stdout: string;
  stderr: string;
  failed: boolean;
  timedOut?: boolean;
}

const tool = (file: string, args: string[], input?: string) =>
  execa(file, args, {
    input,
    reject: false,
    timeout: TOOL_TIMEOUT_MS,
    stdin: input === undefined ? "ignore" : "pipe",
  }) as Promise<ToolResult>;

const unavailable = (name: string, result: ToolResult): KeychainRead => ({
  status: "unavailable",
  reason: result.timedOut
    ? `${name} did not answer`
    : result.exitCode === undefined
      ? `${name} could not be opened`
      : `${name} refused (${result.stderr.trim().split("\n")[0] || `exit ${result.exitCode}`})`,
});

const macos: Keychain = {
  name: "the macOS keychain",
  async read(account) {
    const found = await tool("security", [
      "find-generic-password",
      "-s",
      SERVICE,
      "-a",
      account,
      "-w",
    ]);
    if (!found.failed && found.stdout !== "") {
      return { status: "found", token: found.stdout };
    }
    return found.exitCode === MACOS_NOT_FOUND
      ? { status: "missing" }
      : unavailable(this.name, found);
  },
  async write(account, token) {
    await tool(
      "security",
      ["-i"],
      `add-generic-password -U -s "${SERVICE}" -a "${account}" -w "${token}"\n`,
    );
  },
  async remove(account) {
    await tool("security", [
      "delete-generic-password",
      "-s",
      SERVICE,
      "-a",
      account,
    ]);
  },
};

const secretService: Keychain = {
  name: "the system keyring",
  async read(account) {
    const found = await tool("secret-tool", [
      "lookup",
      "service",
      SERVICE,
      "account",
      account,
    ]);
    if (!found.failed && found.stdout !== "") {
      return { status: "found", token: found.stdout };
    }
    return found.exitCode === 1 && found.stderr.trim() === ""
      ? { status: "missing" }
      : unavailable(this.name, found);
  },
  async write(account, token) {
    await tool(
      "secret-tool",
      ["store", "--label", "4mica CLI", "service", SERVICE, "account", account],
      token,
    );
  },
  async remove(account) {
    await tool("secret-tool", [
      "clear",
      "service",
      SERVICE,
      "account",
      account,
    ]);
  },
};

type Env = Record<string, string | undefined>;

function systemKeychain(): Keychain | undefined {
  if (process.platform === "darwin") return macos;
  if (process.platform === "linux") return secretService;
  return undefined;
}

/** Where a token may be kept now; FOURMICA_CREDENTIAL_STORE=file says nowhere. */
const keychainFor = (env: Env): Keychain | undefined =>
  env.FOURMICA_CREDENTIAL_STORE === "file" ? undefined : systemKeychain();

const keychainRequired = (env: Env) =>
  env.FOURMICA_CREDENTIAL_STORE === "keychain";

const badFile = (path: string) =>
  configError(`${path} is not valid JSON`, {
    code: "BAD_CREDENTIALS_FILE",
    suggestions: [`delete ${path} and sign in again with \`4mica auth login\``],
  });

async function readJson(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw badFile(path);
  }
}

async function writeAtomically(path: string, text: string): Promise<void> {
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, text, { mode: 0o600 });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  if (process.platform !== "win32") await chmod(path, 0o600);
}

async function writeEntry(configDir: string, entry: Entry): Promise<void> {
  await mkdir(credentialsDir(configDir), { recursive: true, mode: 0o700 });
  await writeAtomically(
    credentialsFile(configDir, entry.origin),
    `${JSON.stringify(entry, null, 2)}\n`,
  );
}

async function readEntry(
  configDir: string,
  origin: string,
): Promise<Entry | undefined> {
  const path = credentialsFile(configDir, origin);
  const parsed = await readJson(path);
  if (parsed === undefined) return undefined;
  const entry = parsed as Partial<Entry>;
  if (
    entry.origin !== origin ||
    (entry.storage !== "keychain" && entry.storage !== "file")
  ) {
    throw badFile(path);
  }
  return entry as Entry;
}

interface LockOwner {
  id: string;
  pid: number;
  host: string;
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

async function readOwner(path: string): Promise<LockOwner | undefined> {
  try {
    const owner = JSON.parse(await readFile(path, "utf8")) as LockOwner;
    return typeof owner.id === "string" ? owner : undefined;
  } catch {
    return undefined;
  }
}

async function isStale(path: string): Promise<LockOwner | false> {
  const [owner, held] = await Promise.all([
    readOwner(path),
    stat(path).catch(() => undefined),
  ]);
  if (!held) return false;
  const quiet = Date.now() - held.mtimeMs > LOCK_STALE_MS;
  if (!owner) return quiet ? { id: "", pid: 0, host: "" } : false;
  if (owner.host === hostname()) return isAlive(owner.pid) ? false : owner;
  return quiet ? owner : false;
}

/**
 * Takes the lock with its owner already in it. The file appears whole, so no
 * one ever reads a half-written lock and judges it abandoned.
 */
async function tryAcquire(path: string, me: LockOwner): Promise<boolean> {
  const draft = `${path}.${me.id}.tmp`;
  await writeFile(draft, JSON.stringify(me), { mode: 0o600 });
  try {
    await link(draft, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    await rm(draft, { force: true });
  }
}

/**
 * Removes an abandoned lock. Judging and removing are two steps, so two
 * commands breaking the same lock could otherwise have the slower remove the
 * lock the faster has since taken. Breakers take turns through a second lock
 * and judge again once they hold it; while one does, the lock can only go
 * away by being broken, so what it removes is what it judged.
 */
async function breakStale(path: string): Promise<boolean> {
  const turn = `${path}.break`;
  try {
    await (await open(turn, "wx", 0o600)).close();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // A turn lasts a moment, so one that outlives that was left by a crash.
    const held = await stat(turn).catch(() => undefined);
    if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS) {
      await rm(turn, { force: true });
    }
    return false;
  }
  try {
    const stale = await isStale(path);
    if (!stale) return false;
    debug(`taking over a stale credentials lock (pid ${stale.pid})`);
    await rm(path, { force: true });
    return true;
  } finally {
    await rm(turn, { force: true });
  }
}

const lockedError = (path: string) =>
  configError("another 4mica command is changing the sign-in", {
    code: "CREDENTIALS_LOCKED",
    retryable: true,
    suggestions: [
      "wait for it to finish and try again",
      `if none is running, delete ${path}`,
    ],
  });

const lockLost = () =>
  configError(
    "another 4mica command took over the sign-in while this one was paused",
    {
      code: "CREDENTIALS_LOCK_LOST",
      retryable: true,
      suggestions: ["run the command again"],
    },
  );

export async function withCredentialLock<T>(
  configDir: string,
  origin: string,
  use: (assertHeld: () => Promise<void>) => Promise<T>,
): Promise<T> {
  await mkdir(credentialsDir(configDir), { recursive: true, mode: 0o700 });
  const path = `${credentialsFile(configDir, origin)}.lock`;
  const me: LockOwner = {
    id: randomUUID(),
    pid: process.pid,
    host: hostname(),
  };
  const deadline = Date.now() + LOCK_WAIT_MS;

  for (;;) {
    if (await tryAcquire(path, me)) break;
    if ((await isStale(path)) && (await breakStale(path))) continue;
    if (Date.now() > deadline) throw lockedError(path);
    await sleep(50 + Math.floor(Math.random() * 100));
  }

  const heartbeat = setInterval(() => {
    const now = new Date();
    void utimes(path, now, now).catch(() => undefined);
  }, LOCK_HEARTBEAT_MS);
  heartbeat.unref();

  const assertHeld = async () => {
    if ((await readOwner(path))?.id !== me.id) throw lockLost();
  };

  try {
    return await use(assertHeld);
  } finally {
    clearInterval(heartbeat);
    const owner = await readOwner(path);
    if (owner?.id === me.id) await rm(path, { force: true });
  }
}

export async function storedOrigins(configDir: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(credentialsDir(configDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const origins: string[] = [];
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    // Only a hint for "you are signed in elsewhere": a file that cannot be
    // read is left for the command that uses it to report.
    const entry = (await readJson(join(credentialsDir(configDir), name)).catch(
      (error: Error) => {
        debug(`skipping ${name}: ${error.message}`);
        return undefined;
      },
    )) as Partial<Entry> | undefined;
    if (typeof entry?.origin === "string") origins.push(entry.origin);
  }
  return origins;
}

export async function loadToken(
  configDir: string,
  origin: string,
  env: Env = process.env,
): Promise<CredentialResult> {
  const entry = await readEntry(configDir, origin);
  if (!entry) return { status: "missing" };
  if (entry.storage === "file") {
    return typeof entry.token === "string"
      ? {
          status: "found",
          credential: { token: entry.token, storage: "file", kind: entry.kind },
        }
      : { status: "missing" };
  }
  const keychain = keychainFor(env);
  if (!keychain) {
    return {
      status: "unavailable",
      reason:
        env.FOURMICA_CREDENTIAL_STORE === "file"
          ? "the token is in the system keychain, which FOURMICA_CREDENTIAL_STORE=file turns off"
          : "the token is in a system keychain this platform does not have",
    };
  }
  const read = await keychain.read(keychainAccount(configDir, origin));
  if (read.status !== "found") return read;
  return {
    status: "found",
    credential: { token: read.token, storage: "keychain", kind: entry.kind },
  };
}

export interface SaveOptions {
  kind?: SessionKind;
  fileOnly?: boolean;
  env?: Env;
}

/**
 * Takes the token out of the system keychain, and says why if it is still
 * there. FOURMICA_CREDENTIAL_STORE only chooses where new tokens go, so a
 * token kept in the keychain before it was set is still cleared.
 */
async function clearKeychain(
  configDir: string,
  origin: string,
): Promise<string | undefined> {
  const keychain = systemKeychain();
  if (!keychain) return undefined;
  const account = keychainAccount(configDir, origin);
  try {
    await keychain.remove(account);
  } catch (error) {
    debug(`could not clear the keychain entry: ${(error as Error).message}`);
  }
  const left = await keychain.read(account);
  if (left.status === "missing") return undefined;
  return left.status === "found" ? `${keychain.name} kept it` : left.reason;
}

const stuckInKeychain = (reason: string, suggestions: string[]) =>
  configError(
    `the token in the system keychain could not be removed: ${reason}`,
    {
      code: "KEYCHAIN_UNAVAILABLE",
      retryable: true,
      suggestions: [
        "unlock the keychain, or approve the cli's access to it, and try again",
        ...suggestions,
      ],
    },
  );

export async function saveToken(
  configDir: string,
  origin: string,
  token: string,
  options: SaveOptions = {},
): Promise<{ storage: Storage; where: string }> {
  const env = options.env ?? process.env;
  const keychain = options.fileOnly ? undefined : keychainFor(env);
  const tried = Boolean(keychain && TOKEN.test(token));
  if (keychain && tried) {
    const account = keychainAccount(configDir, origin);
    try {
      await keychain.write(account, token);
      const check = await keychain.read(account);
      if (check.status === "found" && check.token === token) {
        await writeEntry(configDir, {
          origin,
          storage: "keychain",
          kind: options.kind,
        });
        return { storage: "keychain", where: keychain.name };
      }
      debug(`${keychain.name} did not keep the token`);
    } catch (error) {
      debug(`${keychain.name} is not usable: ${(error as Error).message}`);
    }
  }
  if (keychainRequired(env)) {
    throw configError("the system keychain could not keep the token", {
      code: "KEYCHAIN_UNAVAILABLE",
      suggestions: [
        keychain
          ? `unlock ${keychain.name} and sign in again`
          : "this system has no keychain the cli can use; on Linux, install secret-tool",
        "or allow a file readable by your user only: unset FOURMICA_CREDENTIAL_STORE",
      ],
    });
  }
  // The token is going to a file, so the keychain must not keep a token for
  // this sign-in: the one saved before, or this one if the keychain took it
  // after all. Nothing would point at it, and logout could not remove it.
  const before = await readEntry(configDir, origin).catch(() => undefined);
  const held = before?.storage === "keychain";
  const stuck =
    held || tried ? await clearKeychain(configDir, origin) : undefined;
  if (stuck) {
    if (held) {
      throw stuckInKeychain(stuck, [
        "or sign in again keeping the token there: drop --insecure-storage and FOURMICA_CREDENTIAL_STORE=file",
      ]);
    }
    debug(`the keychain may still hold this token: ${stuck}`);
  }
  await writeEntry(configDir, {
    origin,
    storage: "file",
    kind: options.kind,
    token,
  });
  return { storage: "file", where: credentialsFile(configDir, origin) };
}

export interface RemoveOptions {
  /** Forget the sign-in here even if its token cannot be taken out of the keychain. */
  forget?: boolean;
}

export async function removeToken(
  configDir: string,
  origin: string,
  options: RemoveOptions = {},
): Promise<boolean> {
  const entry = await readEntry(configDir, origin);
  if (!entry) return false;
  if (entry.storage === "keychain") {
    const stuck = await clearKeychain(configDir, origin);
    if (stuck && !options.forget) {
      throw stuckInKeychain(stuck, [
        "or, to leave it there, run `4mica auth logout --forget`",
      ]);
    }
    if (stuck) {
      warning(
        `the token is still in the system keychain (${stuck}); delete the "${SERVICE}" entry by hand`,
      );
    }
  }
  await rm(credentialsFile(configDir, origin), { force: true });
  return true;
}
