// node packages/release/src/cli.ts <command>
//
//   sync [--no-lock]          copy package.json versions into pyproject.toml / Cargo.toml,
//                             then refresh uv.lock and Cargo.lock (part of `pnpm version-packages`)
//   verify                    fail when a manifest disagrees with its package.json
//   no-pending                fail when .changeset/ still holds changesets
//   require-changesets <base> fail when the change from <base> to HEAD touches a published
//                             package without a changeset naming it. In a pull_request run
//                             <base> is HEAD^1: the merge commit's first parent is the base.
//   plan                      write each package's unpublished version to $GITHUB_OUTPUT
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pendingChangesets, uncovered } from "./changesets.ts";
import { isPublished } from "./registry.ts";
import { targets } from "./targets.ts";
import { drift, repoRoot, stubVersion, sync } from "./versions.ts";

const fail = (message: string): never => {
  console.error(`::error::${message}`);
  process.exit(1);
};

const git = (...args: string[]): string[] =>
  execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);

const run = (command: string, args: string[], cwd: string) => {
  console.log(`$ ${command} ${args.join(" ")}  (${cwd})`);
  execFileSync(command, args, { cwd: join(repoRoot, cwd), stdio: "inherit" });
};

const commands: Record<string, (args: string[]) => Promise<void> | void> = {
  sync(args) {
    for (const { target, manifest, stub } of sync(repoRoot, targets)) {
      console.log(
        `${target.name}: ${target.manifest?.file} ${manifest} -> ${stub}`,
      );
    }
    if (args.includes("--no-lock")) return;
    // Every lockfile, not just the changed ones: 4mica-x402 locks sdk-4mica by path.
    for (const target of targets) {
      if (target.registry === "pypi") run("uv", ["lock"], target.dir);
    }
    run("cargo", ["update", "--workspace"], ".");
  },

  verify() {
    const mismatched = drift(repoRoot, targets);
    for (const { target, stub, manifest } of mismatched) {
      console.error(
        `::error file=${target.dir}/${target.manifest?.file}::${target.name} is ${stub} in package.json but ${manifest} here. Run \`pnpm release:sync\`.`,
      );
    }
    if (mismatched.length) process.exit(1);
  },

  "no-pending"() {
    const pending = pendingChangesets(repoRoot);
    if (pending.length) {
      fail(
        `unreleased changesets: ${pending.join(", ")}. Run \`pnpm version-packages\` in a pull request into dev, then promote dev.`,
      );
    }
  },

  "require-changesets"([base]) {
    if (!base) fail("usage: require-changesets <base ref>");
    const changed = git("diff", "--name-only", base, "HEAD");
    const added = git(
      "diff",
      "--name-only",
      "--diff-filter=AM",
      base,
      "HEAD",
      "--",
      ".changeset",
    ).filter((path) => path.endsWith(".md") && path !== ".changeset/README.md");
    const contents = added.map((path) =>
      readFileSync(join(repoRoot, path), "utf8"),
    );
    const missing = uncovered(targets, changed, contents);
    if (missing.length) {
      fail(
        `no changeset for ${missing.map((t) => t.name).join(", ")}. Run \`pnpm changeset\` and pick them, or \`pnpm changeset --empty\` when the change does not ship.`,
      );
    }
    console.log(
      `changesets cover this pull request (${added.length} added or changed)`,
    );
  },

  async plan() {
    const githubToken = process.env.GITHUB_TOKEN;
    const outputs: Record<string, string> = {};
    const npm: string[] = [];
    const rows = ["| Package | Version | Status |", "| --- | --- | --- |"];
    for (const target of targets) {
      const version = stubVersion(repoRoot, target);
      const published = await isPublished(target, version, fetch, githubToken);
      rows.push(
        `| ${target.name} | ${version} | ${published ? "published" : "**to publish**"} |`,
      );
      if (published) continue;
      if (target.registry === "npm") npm.push(`${target.name}@${version}`);
      else if (target.output) outputs[target.output] = version;
    }
    outputs.npm = npm.join(" ");
    const lines = Object.entries(outputs).map(
      ([key, value]) => `${key}=${value}`,
    );
    console.log(rows.join("\n"));
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${rows.join("\n")}\n`);
    }
  },
};

const [command, ...args] = process.argv.slice(2);
const handler = command ? commands[command] : undefined;
if (!handler) fail(`usage: cli.ts <${Object.keys(commands).join("|")}>`);
await (handler as NonNullable<typeof handler>)(args);
