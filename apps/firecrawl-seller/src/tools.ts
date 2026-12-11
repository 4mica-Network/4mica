import type { ZodRawShapeCompat } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { z } from "zod";

/** A Firecrawl endpoint as a tool of the same name, taking a subset of its request body. */
export interface PaidTool {
  kind: "paid";
  name: string;
  description: string;
  method: "POST";
  path: string;
  input: ZodRawShapeCompat;
  /** In micro-USD. */
  cap: number;
  /** Its cost is known only once the job finishes. */
  startsJob?: boolean;
}

/** Free. Calls `path/{id}` on a job started at `path`. */
export interface JobTool {
  kind: "job";
  name: string;
  description: string;
  method: "GET" | "DELETE";
  path: string;
}

export type Tool = PaidTool | JobTool;

export const JOB_INPUT = { id: z.string().uuid() };

// The dearest credit among the proxy's accounts (Hobby: $16 for 3000), so a cap covers any of them.
const MAX_CREDIT_PRICE = 6_000;

/** The cap for a call that uses at most `n` credits. */
const credits = (n: number) => n * MAX_CREDIT_PRICE;

const pages = z.number().int().min(1).max(10);
const strings = z.array(z.string()).optional();

/**
 * No formats or actions that cost more than a page's credit. The proxy and PDF pages are pinned:
 * Firecrawl's `auto` proxy can fall back to a pricier one, and a PDF is billed per page.
 */
const pageOptions = (pdfPages: number) => ({
  formats: z.array(z.enum(["markdown", "html", "rawHtml", "links"])).optional(),
  onlyMainContent: z.boolean().optional(),
  includeTags: strings,
  excludeTags: strings,
  waitFor: z.number().int().min(0).max(30_000).optional(),
  proxy: z.literal("basic").default("basic"),
  parsers: z
    .tuple([
      z.object({
        type: z.literal("pdf"),
        maxPages: z.number().int().min(1).max(pdfPages).default(pdfPages),
      }),
    ])
    .default([{ type: "pdf", maxPages: pdfPages }]),
});

const sitemap = z.enum(["include", "skip", "only"]).optional();

export const TOOLS: Tool[] = [
  {
    kind: "paid",
    name: "scrape",
    description: "Scrape one page.",
    method: "POST",
    path: "/v2/scrape",
    input: { url: z.string().url(), ...pageOptions(5) },
    cap: credits(5),
  },
  {
    kind: "paid",
    name: "batch_scrape",
    description:
      "Start scraping up to 10 pages. Returns an id for batch_scrape_status.",
    method: "POST",
    path: "/v2/batch/scrape",
    // A credit a page, so one PDF page.
    input: {
      urls: z.array(z.string().url()).min(1).max(10),
      ...pageOptions(1),
    },
    cap: credits(10),
    startsJob: true,
  },
  {
    kind: "job",
    name: "batch_scrape_status",
    description:
      "A batch scrape's progress and pages. Free; refunds the unused cap once it finishes.",
    method: "GET",
    path: "/v2/batch/scrape",
  },
  {
    kind: "job",
    name: "cancel_batch_scrape",
    description:
      "Cancel a batch scrape. Free; the unused cap is refunded once it shows as finished.",
    method: "DELETE",
    path: "/v2/batch/scrape",
  },
  {
    kind: "paid",
    name: "crawl",
    description:
      "Start crawling a site, up to 10 pages. Returns an id for crawl_status.",
    method: "POST",
    path: "/v2/crawl",
    input: {
      url: z.string().url(),
      limit: pages.default(10),
      includePaths: strings,
      excludePaths: strings,
      maxDiscoveryDepth: z.number().int().min(0).optional(),
      sitemap,
      ignoreQueryParameters: z.boolean().optional(),
      crawlEntireDomain: z.boolean().optional(),
      allowExternalLinks: z.boolean().optional(),
      allowSubdomains: z.boolean().optional(),
      scrapeOptions: z.object(pageOptions(1)).default({}),
    },
    cap: credits(10),
    startsJob: true,
  },
  {
    kind: "job",
    name: "crawl_status",
    description:
      "A crawl's progress and pages. Free; refunds the unused cap once it finishes.",
    method: "GET",
    path: "/v2/crawl",
  },
  {
    kind: "job",
    name: "cancel_crawl",
    description:
      "Cancel a crawl. Free; the unused cap is refunded once it shows as finished.",
    method: "DELETE",
    path: "/v2/crawl",
  },
  {
    kind: "paid",
    name: "map",
    description: "List a site's URLs.",
    method: "POST",
    path: "/v2/map",
    input: {
      url: z.string().url(),
      search: z.string().optional(),
      sitemap,
      includeSubdomains: z.boolean().optional(),
      ignoreQueryParameters: z.boolean().optional(),
      limit: z.number().int().min(1).max(100_000).optional(),
    },
    cap: credits(1),
  },
  {
    kind: "paid",
    name: "search",
    description: "Search the web; returns titles, URLs and descriptions.",
    method: "POST",
    path: "/v2/search",
    input: { query: z.string().min(1), limit: pages.default(5) },
    cap: credits(2),
  },
];
