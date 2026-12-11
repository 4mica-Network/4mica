import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Target } from "./targets.ts";
import { readVersion, writeVersion } from "./toml.ts";

export const repoRoot = resolve(import.meta.dirname, "../../..");

export const stubVersion = (root: string, target: Target): string => {
  const pkg = JSON.parse(
    readFileSync(join(root, target.dir, "package.json"), "utf8"),
  );
  if (typeof pkg.version !== "string") {
    throw new Error(`${target.name}: package.json has no version`);
  }
  return pkg.version;
};

const manifestPath = (root: string, target: Target) => {
  if (!target.manifest) throw new Error(`${target.name} has no manifest`);
  return join(root, target.dir, target.manifest.file);
};

export const manifestVersion = (root: string, target: Target): string =>
  readVersion(
    readFileSync(manifestPath(root, target), "utf8"),
    (target.manifest as NonNullable<Target["manifest"]>).section,
  );

export interface Drift {
  target: Target;
  stub: string;
  manifest: string;
}

/** Targets whose native manifest disagrees with their package.json. */
export const drift = (root: string, targets: Target[]): Drift[] =>
  targets
    .filter((target) => target.manifest)
    .map((target) => ({
      target,
      stub: stubVersion(root, target),
      manifest: manifestVersion(root, target),
    }))
    .filter(({ stub, manifest }) => stub !== manifest);

/** Copies each package.json version into its native manifest. */
export const sync = (root: string, targets: Target[]): Drift[] => {
  const changed = drift(root, targets);
  for (const { target, stub } of changed) {
    const path = manifestPath(root, target);
    const section = (target.manifest as NonNullable<Target["manifest"]>)
      .section;
    writeFileSync(
      path,
      writeVersion(readFileSync(path, "utf8"), section, stub),
    );
  }
  return changed;
};
