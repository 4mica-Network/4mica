import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Target } from "./targets.ts";

const ENTRY = /^\s*["']?([^"':\s]+)["']?\s*:\s*(major|minor|patch|none)\s*$/;

/**
 * Package names a changeset releases. An empty list is an empty changeset
 * (`pnpm changeset --empty`), which says on purpose that nothing ships.
 */
export const releasedPackages = (changeset: string): string[] => {
  const lines = changeset.split("\n");
  if (lines[0]?.trim() !== "---") throw new Error("no frontmatter");
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (end === -1) throw new Error("unterminated frontmatter");
  return lines
    .slice(1, end)
    .filter((line) => line.trim())
    .map((line) => {
      const match = line.match(ENTRY);
      if (!match) throw new Error(`cannot read "${line}"`);
      return match[1];
    });
};

export const isChangeset = (path: string): boolean =>
  /^\.changeset\/[^/]+\.md$/.test(path) && path !== ".changeset/README.md";

/** Changesets waiting in the repository: none may be left when releasing. */
export const pendingChangesets = (root: string): string[] =>
  readdirSync(join(root, ".changeset"))
    .map((file) => `.changeset/${file}`)
    .filter(isChangeset);

const ships = (target: Target, file: string): boolean =>
  target.ships.some((path) => {
    const full = `${target.dir}/${path}`;
    return path.endsWith("/") ? file.startsWith(full) : file === full;
  });

/** Targets whose shipped files are among `files`. */
export const touchedTargets = (targets: Target[], files: string[]): Target[] =>
  targets.filter((target) => files.some((file) => ships(target, file)));

/**
 * Targets a pull request changes without a changeset naming them. An empty
 * changeset in the pull request covers everything.
 */
export const uncovered = (
  targets: Target[],
  changedFiles: string[],
  changesets: string[],
): Target[] => {
  const released = changesets.map(releasedPackages);
  if (released.some((names) => names.length === 0)) return [];
  const named = new Set(released.flat());
  return touchedTargets(targets, changedFiles).filter(
    (target) => !named.has(target.name),
  );
};
