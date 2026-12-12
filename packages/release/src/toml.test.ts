import { describe, expect, it } from "vitest";
import { readVersion, writeVersion } from "./toml.ts";

const cargo = `[package]
name = "sdk-4mica"
version = "2.3.0"
edition.workspace = true

[dependencies]
rpc = { version = "=2.1.0", package = "rpc-4mica" }
version = "not this one"
`;

describe("toml version", () => {
  it("reads the version of the named table only", () => {
    expect(readVersion(cargo, "package")).toBe("2.3.0");
  });

  it("rewrites that line and leaves the rest alone", () => {
    const next = writeVersion(cargo, "package", "2.4.0");
    expect(readVersion(next, "package")).toBe("2.4.0");
    expect(next.replace('"2.4.0"', '"2.3.0"')).toBe(cargo);
  });

  it("does not take a version from a later table", () => {
    expect(() =>
      readVersion(
        '[project]\nname = "x"\n\n[tool]\nversion = "1"\n',
        "project",
      ),
    ).toThrow("no version in [project]");
  });

  it("refuses a file without the table", () => {
    expect(() => readVersion('version = "1"\n', "project")).toThrow(
      "no [project] table",
    );
  });
});
