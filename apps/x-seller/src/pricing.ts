// Calculates the cap before a call and the real cost after it. X does not return the cost of a call.

import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ToolResult } from "./tool-result.js";

// Prices in micro-USD. Source: https://docs.x.com/x-api/getting-started/pricing
const USER_PRICE = 10_000;
/** Posts, lists, Spaces, communities, news and media. */
const ITEM_PRICE = 5_000;
const PRICE_PER_REQUEST: Record<string, number> = {
  get_posts_counts_recent: 5_000,
  get_trends_by_woeid: 10_000,
};

/** Higher than one post, because X also bills the authors and quoted posts in `includes`. */
const CAP_PER_ITEM = 30_000;

interface LimitSchema {
  default?: number;
  minimum?: number;
  maximum?: number;
}

/** The unpaid and the paid call must get the same cap, or the payment is rejected. */
export function capFor(tool: Tool, args: Record<string, unknown>): number {
  return (
    PRICE_PER_REQUEST[tool.name] ?? itemsRequested(tool, args) * CAP_PER_ITEM
  );
}

/** Returns `undefined` if the result can't be parsed. */
export function costOf(tool: string, result: ToolResult): number | undefined {
  if (result.isError) return 0;
  return PRICE_PER_REQUEST[tool] ?? priceOfItems(result);
}

function itemsRequested(tool: Tool, args: Record<string, unknown>): number {
  const { properties = {}, required = [] } = tool.inputSchema;
  const lookups = required
    .map((name) => args[name])
    .filter(Array.isArray)
    .map((ids) => ids.length);
  const limit = properties.max_results as LimitSchema | undefined;
  return Math.max(
    1,
    ...lookups,
    limit ? resultLimit(limit, args.max_results) : 1,
  );
}

function resultLimit(schema: LimitSchema, requested: unknown): number {
  const { minimum = 1, maximum = 100 } = schema;
  const limit = Number(requested ?? schema.default ?? maximum);
  if (!Number.isFinite(limit)) return maximum;
  return Math.min(Math.max(Math.ceil(limit), minimum), maximum);
}

function priceOfItems({ content }: ToolResult): number | undefined {
  try {
    const { data = [], includes = {} } = JSON.parse(content[0]?.text ?? "");
    return [data, ...Object.values(includes)]
      .flat()
      .filter((item) => item !== null)
      .reduce<number>((total, item) => total + priceOf(item), 0);
  } catch {
    return undefined;
  }
}

/** Only users have a `username`. */
function priceOf(item: object): number {
  return "username" in item ? USER_PRICE : ITEM_PRICE;
}
