export type Registry = "npm" | "pypi" | "crates" | "ghcr";

export interface Target {
  /** Workspace package name. Released versions are tagged `<name>@<version>`. */
  name: string;
  /** Repository-relative directory of the package.json Changesets versions. */
  dir: string;
  registry: Registry;
  /** Name on the registry, when it is not `name`. */
  dist?: string;
  /**
   * The native manifest. Changesets only reads package.json, so `sync` copies
   * the version from there into this file.
   */
  manifest?: { file: string; section: "project" | "package" };
  /**
   * What ships, relative to `dir`: a change here needs a changeset. A trailing
   * slash marks a directory. Manifests are left out on purpose, so a version
   * PR or a dependency bump does not ask for one.
   */
  ships: string[];
  /** Release workflow output that carries the version still to publish. */
  output?: string;
}

export const targets: Target[] = [
  {
    name: "@4mica/sdk",
    dir: "packages/sdk",
    registry: "npm",
    ships: ["src/", "networks.json", "tsup.config.ts"],
  },
  {
    name: "@4mica/cli",
    dir: "packages/cli",
    registry: "npm",
    ships: ["src/", "bin/", "templates/", "tsup.config.ts"],
  },
  {
    name: "@4mica/x402",
    dir: "apps/facilitator/packages/typescript/x402",
    registry: "npm",
    ships: ["src/", "tsconfig.build.json"],
  },
  {
    name: "@4mica/sdk-python",
    dir: "packages/sdk-python",
    registry: "pypi",
    dist: "sdk-4mica",
    manifest: { file: "pyproject.toml", section: "project" },
    ships: ["fourmica_sdk/"],
    output: "sdk_python",
  },
  {
    name: "@4mica/x402-python",
    dir: "apps/facilitator/packages/python/x402",
    registry: "pypi",
    dist: "4mica-x402",
    manifest: { file: "pyproject.toml", section: "project" },
    ships: ["src/"],
    output: "x402_python",
  },
  {
    name: "@4mica/sdk-rust",
    dir: "packages/sdk-rust",
    registry: "crates",
    dist: "sdk-4mica",
    manifest: { file: "Cargo.toml", section: "package" },
    ships: ["src/"],
    output: "sdk_rust",
  },
  {
    name: "@4mica/facilitator",
    dir: "apps/facilitator",
    registry: "ghcr",
    dist: "4mica-network/facilitator-4mica",
    manifest: { file: "Cargo.toml", section: "package" },
    ships: ["src/", "Dockerfile"],
    output: "facilitator",
  },
];

export const distName = (target: Target): string => target.dist ?? target.name;
