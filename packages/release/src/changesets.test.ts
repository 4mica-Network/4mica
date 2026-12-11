import { describe, expect, it } from "vitest";
import {
  isChangeset,
  releasedPackages,
  touchedTargets,
  uncovered,
} from "./changesets.ts";
import { targets } from "./targets.ts";

const changeset = (...lines: string[]) =>
  `---\n${lines.join("\n")}\n---\n\nSummary.\n`;

describe("releasedPackages", () => {
  it("reads quoted and bare names", () => {
    expect(
      releasedPackages(changeset('"@4mica/sdk": minor', "@4mica/cli: patch")),
    ).toEqual(["@4mica/sdk", "@4mica/cli"]);
  });

  it("reads an empty changeset as releasing nothing", () => {
    expect(releasedPackages("---\n---\n")).toEqual([]);
  });

  it("refuses a file that is not a changeset", () => {
    expect(() => releasedPackages("# Changesets\n")).toThrow("no frontmatter");
    expect(() => releasedPackages(changeset('"@4mica/sdk": huge'))).toThrow(
      "cannot read",
    );
  });
});

describe("isChangeset", () => {
  it("skips the folder's README and other files", () => {
    expect(isChangeset(".changeset/brave-cats.md")).toBe(true);
    expect(isChangeset(".changeset/README.md")).toBe(false);
    expect(isChangeset(".changeset/config.json")).toBe(false);
  });
});

describe("touchedTargets", () => {
  const names = (files: string[]) =>
    touchedTargets(targets, files).map((t) => t.name);

  it("counts what ships", () => {
    expect(
      names([
        "packages/sdk/src/index.ts",
        "packages/sdk-python/fourmica_sdk/client.py",
        "packages/sdk-rust/src/lib.rs",
        "apps/facilitator/Dockerfile",
      ]),
    ).toEqual([
      "@4mica/sdk",
      "@4mica/sdk-python",
      "@4mica/sdk-rust",
      "@4mica/facilitator",
    ]);
  });

  it("ignores tests, docs and manifests", () => {
    expect(
      names([
        "packages/sdk/tests/client.test.ts",
        "packages/sdk/README.md",
        "packages/sdk/package.json",
        "packages/sdk-rust/Cargo.toml",
        "apps/facilitator/tests/e2e.rs",
      ]),
    ).toEqual([]);
  });

  it("gives a nested package's files to that package, not the facilitator", () => {
    expect(
      names([
        "apps/facilitator/packages/typescript/x402/src/index.ts",
        "apps/facilitator/packages/python/x402/src/fourmica_x402/client.py",
        "apps/facilitator/examples/ts_client/src/index.ts",
      ]),
    ).toEqual(["@4mica/x402", "@4mica/x402-python"]);
  });

  it("does not mistake a sibling with a common prefix", () => {
    expect(names(["packages/sdk-rust/src/lib.rs"])).toEqual([
      "@4mica/sdk-rust",
    ]);
  });
});

describe("uncovered", () => {
  const files = ["packages/sdk/src/index.ts", "packages/cli/src/index.ts"];

  it("lists packages no changeset names", () => {
    expect(
      uncovered(targets, files, [changeset('"@4mica/sdk": patch')]).map(
        (t) => t.name,
      ),
    ).toEqual(["@4mica/cli"]);
  });

  it("is satisfied when every package is named", () => {
    expect(
      uncovered(targets, files, [
        changeset('"@4mica/sdk": patch', '"@4mica/cli": patch'),
      ]),
    ).toEqual([]);
  });

  it("accepts an empty changeset for everything", () => {
    expect(uncovered(targets, files, ["---\n---\n"])).toEqual([]);
  });
});
