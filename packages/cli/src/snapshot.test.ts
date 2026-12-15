import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (...path: string[]) =>
  JSON.parse(readFileSync(join(repoRoot, ...path), "utf8"));

describe("snapshot.json", () => {
  it("has every public @4mica package at its current version", () => {
    const versions: Record<string, string> = {};
    for (const dir of ["packages", "apps/facilitator/packages/typescript"]) {
      for (const entry of readdirSync(join(repoRoot, dir))) {
        let pkg: { name?: string; version?: string; private?: boolean };
        try {
          pkg = read(dir, entry, "package.json");
        } catch {
          continue;
        }
        if (pkg.name?.startsWith("@4mica/") && pkg.version && !pkg.private) {
          versions[pkg.name] = pkg.version;
        }
      }
    }
    expect(read("packages/cli/snapshot.json").fourMica).toEqual(versions);
  });
});
