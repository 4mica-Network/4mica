import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/**
 * The macOS `security` tool, kept in memory: these tests drive the keychain
 * code on every platform without touching a real keychain.
 */
const keychain = vi.hoisted(() => ({
  items: new Map<string, string>(),
  locked: false,
}));

vi.mock("execa", () => ({
  execa: vi.fn(async (_file: string, args: string[], options) => {
    const done = (exitCode: number, stdout = "", stderr = "") => ({
      exitCode,
      stdout,
      stderr,
      failed: exitCode !== 0,
    });
    if (keychain.locked)
      return done(51, "", "User interaction is not allowed.");
    const account = args[args.indexOf("-a") + 1];
    if (args[0] === "find-generic-password") {
      const token = keychain.items.get(account);
      return token === undefined ? done(44) : done(0, token);
    }
    if (args[0] === "delete-generic-password") {
      return done(keychain.items.delete(account) ? 0 : 44);
    }
    if (args[0] === "-i") {
      const [, name, token] =
        /-a "([^"]*)" -w "([^"]*)"/.exec(options.input) ?? [];
      keychain.items.set(name, token);
      return done(0);
    }
    return done(1, "", `unexpected ${args.join(" ")}`);
  }),
}));

const { credentialsFile, keychainAccount, loadToken, removeToken, saveToken } =
  await import("./credentials.js");

const A = "https://api.app.4mica.io";
const platform = Object.getOwnPropertyDescriptor(process, "platform");

let dir: string;

beforeAll(() => {
  Object.defineProperty(process, "platform", { value: "darwin" });
});
afterAll(() => {
  if (platform) Object.defineProperty(process, "platform", platform);
});
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "4mica-cli-"));
  keychain.items.clear();
  keychain.locked = false;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const tokenIn = async (configDir: string) => {
  const result = await loadToken(configDir, A, {});
  return result.status === "found" ? result.credential.token : result.status;
};

describe("the token store, with a keychain", () => {
  it("keeps the token in the keychain, with only a pointer in the file", async () => {
    const kept = await saveToken(dir, A, "4mica_cli_one", { env: {} });

    expect(kept.storage).toBe("keychain");
    expect(await tokenIn(dir)).toBe("4mica_cli_one");
    expect(await readFile(credentialsFile(dir, A), "utf8")).not.toContain(
      "4mica_cli_one",
    );
  });

  it("keeps each config dir's sign-in apart", async () => {
    const other = await mkdtemp(join(tmpdir(), "4mica-cli-"));
    await saveToken(dir, A, "4mica_cli_one", { env: {} });
    await saveToken(other, A, "4mica_cli_two", { env: {} });

    expect(await tokenIn(dir)).toBe("4mica_cli_one");
    expect(await tokenIn(other)).toBe("4mica_cli_two");

    await removeToken(other, A);
    expect(await tokenIn(dir)).toBe("4mica_cli_one");
    expect([...keychain.items.keys()]).toEqual([keychainAccount(dir, A)]);
  });

  it("takes the token out of the keychain on removal, even with the file store chosen since", async () => {
    await saveToken(dir, A, "4mica_cli_one", { env: {} });
    vi.stubEnv("FOURMICA_CREDENTIAL_STORE", "file");

    expect(await removeToken(dir, A)).toBe(true);
    expect(keychain.items.size).toBe(0);
  });

  it("takes the old token out of the keychain when the sign-in moves to a file", async () => {
    await saveToken(dir, A, "4mica_cli_one", { env: {} });
    const kept = await saveToken(dir, A, "4mica_cli_two", {
      env: {},
      fileOnly: true,
    });

    expect(kept.storage).toBe("file");
    expect(keychain.items.size).toBe(0);
    expect(await tokenIn(dir)).toBe("4mica_cli_two");
  });

  it("keeps the sign-in while its token cannot be taken out of the keychain", async () => {
    await saveToken(dir, A, "4mica_cli_one", { env: {} });
    keychain.locked = true;

    await expect(removeToken(dir, A)).rejects.toMatchObject({
      code: "KEYCHAIN_UNAVAILABLE",
    });
    await expect(
      saveToken(dir, A, "4mica_cli_two", { env: {}, fileOnly: true }),
    ).rejects.toMatchObject({ code: "KEYCHAIN_UNAVAILABLE" });
    expect(await readFile(credentialsFile(dir, A), "utf8")).toContain(
      '"keychain"',
    );

    expect(await removeToken(dir, A, { forget: true })).toBe(true);
    await expect(readFile(credentialsFile(dir, A))).rejects.toThrow();
  });
});
