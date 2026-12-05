import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runCommand } from "../../test/run.js";
import { pinJson } from "../../test/shape.js";
import ConfigSet from "../config/set.js";
import EnvCurrent from "./current.js";
import EnvList from "./list.js";
import EnvUse from "./use.js";

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "4mica-cli-"));
});

const run = (command: Parameters<typeof runCommand>[0], argv: string[]) =>
  runCommand(command, argv, home);

describe("4mica env", () => {
  it("stays on production until told otherwise", async () => {
    const current = await run(EnvCurrent, ["--json"]);

    expect(current.json).toEqual({
      environment: "production",
      source: "default",
    });
    pinJson("env current", current.json);
  });

  it("remembers the environment chosen with use", async () => {
    const used = await run(EnvUse, ["sandbox", "--json"]);
    const current = await run(EnvCurrent, ["--json"]);
    const stored = JSON.parse(
      await readFile(join(home, "4mica", "config.json"), "utf8"),
    );

    expect(used.json).toEqual({
      environment: "sandbox",
      previous: "production",
    });
    pinJson("env use", used.json);
    expect(current.json).toEqual({ environment: "sandbox", source: "config" });
    expect(stored.environment).toBe("sandbox");
  });

  it("lets --env win over the saved environment for one run", async () => {
    await run(EnvUse, ["sandbox"]);
    const current = await run(EnvCurrent, ["--env", "production", "--json"]);

    expect(current.json).toEqual({ environment: "production", source: "flag" });
  });

  it("marks the environment in use in the list", async () => {
    await run(EnvUse, ["sandbox"]);
    const listed = await run(EnvList, ["--json"]);

    expect(listed.json).toEqual({
      current: "sandbox",
      environments: [
        { name: "sandbox", current: true },
        { name: "production", current: false },
      ],
    });
    pinJson("env list", listed.json);
  });

  it("refuses an environment it does not know", async () => {
    const used = await run(EnvUse, ["staging"]);
    const flagged = await run(EnvCurrent, ["--env", "staging"]);

    expect(used.error?.code).toBe("UNKNOWN_ENVIRONMENT");
    expect(used.error?.oclif?.exit).toBe(2);
    expect(flagged.error?.code).toBe("UNKNOWN_ENVIRONMENT");
  });

  it("is also a config setting, checked the same way", async () => {
    const set = await run(ConfigSet, ["environment", "Sandbox", "--json"]);
    const bad = await run(ConfigSet, ["environment", "live"]);
    const current = await run(EnvCurrent, ["--json"]);

    expect(set.error).toBeUndefined();
    expect(bad.error?.code).toBe("UNKNOWN_ENVIRONMENT");
    expect(current.json).toEqual({ environment: "sandbox", source: "config" });
  });
});
