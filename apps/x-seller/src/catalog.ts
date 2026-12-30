// Decides which X tools buyers can see. X also lists tools that our key can't use, and one that shows our balance.

import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { Cached } from "./cached.js";
import type { XRpc } from "./rpc.js";
import { operationKey, type Spec, signInOperations } from "./spec.js";

const MINUTE_MS = 60_000;

/** `get_usage_credits` returns the balance of our X account. */
const PRIVATE_TOOLS = new Set(["get_usage_credits"]);

export class ToolCatalog {
  private readonly listed: Cached<Tool[]>;
  private readonly signInOnly: Cached<Set<string>>;

  constructor(rpc: XRpc, fetchSpec: () => Promise<Spec>) {
    this.listed = new Cached("X's tools", 5 * MINUTE_MS, async () => {
      const { tools } = await rpc.list<{ tools: Tool[] }>("tools/list");
      return tools;
    });
    this.signInOnly = new Cached("X's API spec", 60 * MINUTE_MS, async () =>
      signInOperations(await fetchSpec()),
    );
  }

  async available(): Promise<Tool[]> {
    const [tools, signInOnly] = await Promise.all([
      this.listed.get(),
      // If the spec never loaded, show all tools. Calls that need sign-in fail and are refunded.
      this.signInOnly.get().catch(() => new Set<string>()),
    ]);
    return tools.filter(
      ({ name }) =>
        !PRIVATE_TOOLS.has(name) && !signInOnly.has(operationKey(name)),
    );
  }

  async find(name: string): Promise<Tool | undefined> {
    const tools = await this.available();
    return tools.find((tool) => tool.name === name);
  }
}
