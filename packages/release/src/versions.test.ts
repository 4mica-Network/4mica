import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Target, targets } from "./targets.ts";
import {
  drift,
  manifestVersion,
  repoRoot,
  stubVersion,
  sync,
} from "./versions.ts";

describe("this repository", () => {
  it("has a package.json for every release target", () => {
    for (const target of targets) {
      expect(stubVersion(repoRoot, target)).toMatch(/^\d+\.\d+\.\d+/);
    }
  });

  // Changesets bumps package.json only, and `pnpm version-packages` copies the
  // version on. A hand edit to one side alone fails here.
  it("keeps every pyproject.toml and Cargo.toml in step with its package.json", () => {
    expect(
      drift(repoRoot, targets).map(
        ({ target, stub, manifest }) =>
          `${target.name}: ${stub} != ${manifest}`,
      ),
    ).toEqual([]);
  });
});

describe("sync", () => {
  let root = "";
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("copies the package.json version into the manifest", () => {
    const target = targets.find((t) => t.name === "@4mica/sdk-rust") as Target;
    root = mkdtempSync(join(tmpdir(), "release-"));
    const dir = join(root, target.dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ version: "9.0.0" }),
    );
    writeFileSync(
      join(dir, "Cargo.toml"),
      readFileSync(join(repoRoot, target.dir, "Cargo.toml"), "utf8"),
    );

    expect(sync(root, [target]).map((d) => d.stub)).toEqual(["9.0.0"]);
    expect(manifestVersion(root, target)).toBe("9.0.0");
    expect(sync(root, [target])).toEqual([]);
  });
});
