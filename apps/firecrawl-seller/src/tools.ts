import type { ZodRawShapeCompat } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { z } from "zod";

/**
 * A Firecrawl endpoint, as a tool of the same name. Its input is a subset of the endpoint's
 * request body, sent as is: the fields that keep a call within the cap.
 */
export interface PaidTool {
  kind: "paid";
  name: string;
  description: string;
  method: "POST";
  path: string;
  input: ZodRawShapeCompat;
  /** The cap, in micro-USD. The buyer pays it up front and gets back what goes unused. */
  cap: number;
  /** Starts a job, whose cost is only known once it finishes. */
  startsJob?: boolean;
}

/**
 * Free: a call on a job a paid tool started at `path`, sent to `path/{id}`. Pays back the job's
 * unused cap once it finishes.
 */
export interface JobTool {
  kind: "job";
  name: string;
  description: string;
  method: "GET" | "DELETE";
  path: string;
}

export type Tool = PaidTool | JobTool;

export const JOB_INPUT = { id: z.string().uuid() };

const pages = z.number().int().min(1).max(10);
const strings = z.array(z.string()).optional();

// No json, summary or screenshot formats, proxy or actions: they cost more than a page's credit.
const pageOptions = {
  formats: z.array(z.enum(["markdown", "html", "rawHtml", "links"])).optional(),
  onlyMainContent: z.boolean().optional(),
  includeTags: strings,
  excludeTags: strings,
  waitFor: z.number().int().min(0).max(30_000).optional(),
};

const sitemap = z.enum(["include", "skip", "only"]).optional();

export const TOOLS: Tool[] = [
  {
    kind: "paid",
    name: "scrape",
    description: "Scrape one page.",
    method: "POST",
    path: "/v2/scrape",
    input: { url: z.string().url(), ...pageOptions },
    // shortcut: a PDF costs a credit per page, so a long one can cost more than this cap; pass Firecrawl's PDF page limit once confirmed.
    cap: 10_000,
  },
  {
    kind: "paid",
    name: "batch_scrape",
    description:
      "Start scraping up to 10 pages. Returns an id for batch_scrape_status.",
    method: "POST",
    path: "/v2/batch/scrape",
    input: { urls: z.array(z.string().url()).min(1).max(10), ...pageOptions },
    cap: 20_000,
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
      scrapeOptions: z.object(pageOptions).optional(),
    },
    cap: 20_000,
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
    cap: 2_000,
  },
  {
    kind: "paid",
    name: "search",
    description: "Search the web; returns titles, URLs and descriptions.",
    method: "POST",
    path: "/v2/search",
    input: { query: z.string().min(1), limit: pages.default(5) },
    cap: 4_000,
  },
];
