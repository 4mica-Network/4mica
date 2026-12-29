import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { capFor, costOf } from "./pricing.js";
import type { ToolResult } from "./tool-result.js";

const tool = (
  name: string,
  properties: Record<string, object>,
  required: string[] = [],
): Tool => ({ name, inputSchema: { type: "object", properties, required } });

const search = tool(
  "search_posts_all",
  { query: {}, max_results: { default: 10, minimum: 10, maximum: 500 } },
  ["query"],
);

describe("capFor", () => {
  it.each<[string, Tool, Record<string, unknown>, number]>([
    ["the results asked for", search, { query: "a", max_results: 20 }, 600_000],
    ["the default", search, { query: "a" }, 300_000],
    ["no more than X allows", search, { max_results: 1e9 }, 15_000_000],
    ["no less than X allows", search, { max_results: -5 }, 300_000],
    ["the most for nonsense", search, { max_results: "lots" }, 15_000_000],
    [
      "the maximum without a default",
      tool("get_users_posts", { max_results: { minimum: 5, maximum: 100 } }),
      {},
      3_000_000,
    ],
    [
      "the ids to look up",
      tool("get_posts_by_ids", { ids: { type: "array" } }, ["ids"]),
      { ids: ["1", "2", "3"] },
      90_000,
    ],
    [
      "one item otherwise",
      tool("get_users_by_username", { username: {} }, ["username"]),
      { username: "a" },
      30_000,
    ],
    [
      "a flat price",
      tool("get_trends_by_woeid", { woeid: {} }, ["woeid"]),
      { woeid: 1 },
      10_000,
    ],
  ])("covers %s", (_case, asked, args, cap) => {
    expect(capFor(asked, args)).toBe(cap);
  });
});

const result = (body: unknown): ToolResult => ({
  isError: false,
  content: [{ type: "text", text: JSON.stringify(body) }],
});
const posts = (n: number) => Array(n).fill({ id: "1", text: "hi" });
const users = (n: number) => Array(n).fill({ id: "1", username: "a" });

// Response shapes and costs are from real X calls on 2026-12-24.
describe("costOf", () => {
  it.each<[string, string, unknown, number]>([
    [
      "a search with the posts and users X attached",
      "search_posts_all",
      { data: posts(10), includes: { tweets: posts(2), users: users(9) } },
      150_000,
    ],
    ["one user", "get_users_by_username", { data: users(1)[0] }, 10_000],
    [
      "news stories",
      "search_news",
      { data: Array(5).fill({ id: "1", name: "a", summary: "b" }) },
      25_000,
    ],
    [
      "counts, whatever the buckets",
      "get_posts_counts_recent",
      { data: Array(169).fill({ tweet_count: 3 }) },
      5_000,
    ],
    [
      "trends, whatever the number",
      "get_trends_by_woeid",
      { data: Array(20).fill({ trend_name: "a" }) },
      10_000,
    ],
    [
      "lists",
      "get_users_owned_lists",
      { data: Array(2).fill({ id: "1", name: "a" }) },
      10_000,
    ],
    ["a missing user", "get_users_by_username", { data: null }, 0],
    ["an empty search", "search_posts_all", { meta: { result_count: 0 } }, 0],
  ])("prices %s", (_case, name, body, cost) => {
    expect(costOf(name, result(body))).toBe(cost);
  });

  it("charges nothing for a failed call", () => {
    expect(
      costOf("get_trends_by_woeid", { ...result({}), isError: true }),
    ).toBe(0);
  });

  it("does not guess at a result it can't read", () => {
    const unreadable: ToolResult = {
      content: [{ type: "text", text: "<html>" }],
    };
    expect(costOf("search_posts_all", unreadable)).toBeUndefined();
    expect(costOf("search_posts_all", { content: [] })).toBeUndefined();
  });
});
