import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolCatalog } from "./catalog.js";
import type { XRpc } from "./rpc.js";
import type { Spec } from "./spec.js";

const operation = (operationId: string, ...schemes: string[]) => ({
  operationId,
  security: schemes.map((scheme) => ({ [scheme]: [] })),
});
const SPEC: Spec = {
  paths: {
    "/me": { get: operation("getUsersMe", "OAuth2UserToken", "UserToken") },
    "/id": { get: operation("getUsersById", "OAuth2UserToken", "BearerToken") },
    "/open": { get: { operationId: "getOpenApiSpec" } },
  },
};

function catalogOf(names: string[], fetchSpec = async () => SPEC) {
  const tools = names.map(
    (name): Tool => ({ name, inputSchema: { type: "object" } }),
  );
  const rpc = { list: async () => ({ tools }) } as unknown as XRpc;
  return new ToolCatalog(rpc, fetchSpec);
}

const namesIn = async (catalog: ToolCatalog) =>
  (await catalog.available()).map(({ name }) => name);

describe("ToolCatalog", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("leaves out our balance and the tools that need a signed-in user", async () => {
    const catalog = catalogOf([
      "get_users_by_id",
      "get_users_me",
      "get_usage_credits",
    ]);

    expect(await namesIn(catalog)).toEqual(["get_users_by_id"]);
    expect(await catalog.find("get_users_me")).toBeUndefined();
  });

  it("keeps tools the spec does not restrict or does not have", async () => {
    const names = ["get_open_api_spec", "brand_new"];
    expect(await namesIn(catalogOf(names))).toEqual(names);
  });

  it("lists sign-in tools while there is no spec, but never our balance", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const catalog = catalogOf(
      ["get_users_me", "get_usage_credits"],
      async () => {
        throw new Error("down");
      },
    );
    expect(await namesIn(catalog)).toEqual(["get_users_me"]);
  });
});
