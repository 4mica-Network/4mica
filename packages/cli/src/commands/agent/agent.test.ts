import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GRANTED,
  type MockPlatform,
  mockPlatform,
} from "../../test/platform.js";
import { runCommand } from "../../test/run.js";
import { pinJson } from "../../test/shape.js";
import EnvUse from "../env/use.js";
import AgentList from "./list.js";

let home: string;
let platform: MockPlatform;

const agent = (slug: string, endpointUrl: string) => ({
  id: `id-${slug}`,
  slug,
  name: slug,
  status: "ACTIVE",
  visibility: "PRIVATE",
  network: "BASE_SEPOLIA",
  endpointUrl,
});

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "4mica-cli-"));
  platform = await mockPlatform();
  platform.tokens.add(GRANTED);
  platform.agents = {
    production: [agent("atlas", "https://atlas.example.com")],
    sandbox: [agent("atlas", "http://localhost:3000")],
  };
});

afterEach(async () => {
  await platform.close();
});

const run = (command: Parameters<typeof runCommand>[0], argv: string[]) =>
  runCommand(command, argv, home, {
    FOURMICA_API_URL: platform.url,
    FOURMICA_TOKEN: GRANTED,
  });

describe("4mica agent list", () => {
  it("lists production agents for a cli that never chose", async () => {
    const listed = await run(AgentList, ["--json"]);

    expect(platform.environments.at(-1)).toBe("production");
    expect(listed.json).toMatchObject({
      environment: "production",
      agents: [{ slug: "atlas", endpointUrl: "https://atlas.example.com" }],
    });
    pinJson("agent list", listed.json);
  });

  it("lists the environment chosen with env use", async () => {
    await run(EnvUse, ["sandbox"]);
    const listed = await run(AgentList, ["--json"]);

    expect(platform.environments.at(-1)).toBe("sandbox");
    expect(listed.json).toMatchObject({
      environment: "sandbox",
      agents: [{ slug: "atlas", endpointUrl: "http://localhost:3000" }],
    });
  });

  it("lets --env win over env use", async () => {
    await run(EnvUse, ["sandbox"]);
    const listed = await run(AgentList, ["--env", "production", "--json"]);

    expect(platform.environments.at(-1)).toBe("production");
    expect(listed.json).toMatchObject({ environment: "production" });
  });

  it("says which environment it read", async () => {
    const listed = await run(AgentList, ["--env", "sandbox"]);

    expect(listed.stderr).toContain("environment: sandbox");
    expect(listed.stdout).toContain("localhost:3000");
  });

  it("asks for agents:read when the session lacks it", async () => {
    platform.sessionScopes = ["account:read", "wallets:read"];
    const listed = await run(AgentList, []);

    expect(listed.error?.code).toBe("INSUFFICIENT_SCOPE");
    expect(listed.error?.suggestions?.join(" ")).toContain("agents:read");
  });

  it("refuses an unknown environment before calling the platform", async () => {
    const listed = await run(AgentList, ["--env", "staging"]);

    expect(listed.error?.code).toBe("UNKNOWN_ENVIRONMENT");
    expect(platform.environments).toEqual([]);
  });
});
