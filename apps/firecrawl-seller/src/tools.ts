import type {
  ShapeOutput,
  ZodRawShapeCompat,
} from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { z } from "zod";
import type { ProxyCall } from "./proxy.js";

/** A Firecrawl endpoint offered as an MCP tool. */
interface BaseTool<S extends ZodRawShapeCompat> {
  name: string;
  description: string;
  input: S;
  request(args: ShapeOutput<S>): Omit<ProxyCall, "payer" | "maxCost">;
}

/** Charges a cap up front and pays back what the call does not use. */
export interface PaidTool<S extends ZodRawShapeCompat = ZodRawShapeCompat>
  extends BaseTool<S> {
  kind: "paid";
  /** The cap, in micro-USD. */
  cap: number;
  /** Starts a crawl, whose cost is only known once it finishes. */
  startsCrawl?: boolean;
}

const crawlRef = { id: z.string().uuid() };

/** Free: reports a crawl, and pays back its unused cap once it finishes. */
export interface CrawlStatusTool extends BaseTool<typeof crawlRef> {
  kind: "crawl_status";
}

export type Tool = PaidTool | CrawlStatusTool;

/** Types a paid tool's `request` by its own input. */
const paidTool = <S extends ZodRawShapeCompat>(tool: PaidTool<S>): PaidTool =>
  tool;

const pages = z.number().int().min(1).max(10);
const markdown = { formats: ["markdown"], onlyMainContent: true };

export const TOOLS: Tool[] = [
  paidTool({
    kind: "paid",
    name: "scrape",
    description: "Scrape one page as markdown.",
    input: { url: z.string().url() },
    // shortcut: a PDF costs a credit per page, so a long one can cost more than this cap; pass Firecrawl's PDF page limit once confirmed.
    cap: 10_000,
    request: ({ url }) => ({
      method: "POST",
      path: "/v2/scrape",
      body: { url, ...markdown },
    }),
  }),
  paidTool({
    kind: "paid",
    name: "search",
    description: "Search the web; returns titles, URLs and descriptions.",
    input: { query: z.string().min(1), limit: pages.default(5) },
    cap: 4_000,
    request: ({ query, limit }) => ({
      method: "POST",
      path: "/v2/search",
      body: { query, limit },
    }),
  }),
  paidTool({
    kind: "paid",
    name: "map",
    description: "List a site's URLs.",
    input: { url: z.string().url() },
    cap: 2_000,
    request: ({ url }) => ({ method: "POST", path: "/v2/map", body: { url } }),
  }),
  paidTool({
    kind: "paid",
    name: "crawl",
    description:
      "Start crawling a site as markdown, up to 10 pages. Returns an id for crawl_status.",
    input: { url: z.string().url(), limit: pages.default(10) },
    cap: 20_000,
    startsCrawl: true,
    request: ({ url, limit }) => ({
      method: "POST",
      path: "/v2/crawl",
      body: { url, limit, scrapeOptions: markdown },
    }),
  }),
  {
    kind: "crawl_status",
    name: "crawl_status",
    description:
      "A crawl's progress and pages. Free; refunds the unused cap once the crawl finishes.",
    input: crawlRef,
    request: ({ id }) => ({ method: "GET", path: `/v2/crawl/${id}` }),
  },
];
