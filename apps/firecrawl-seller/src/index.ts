import {
  FourMicaBilling,
  loadConfig,
  proxyClient,
  serveMcp,
} from "@4mica/mcp-seller";
import { FirecrawlSeller } from "./server.js";

const config = loadConfig(3020);
const seller = new FirecrawlSeller(
  await FourMicaBilling.create("firecrawl", config),
  proxyClient({
    baseUrl: config.PROXY_URL,
    token: config.PROXY_TOKEN,
    provider: "firecrawl",
    // The proxy gives Firecrawl 330 s.
    timeoutMs: 340_000,
  }),
);
setInterval(() => seller.sweep(), 60_000);

serveMcp("Firecrawl", config, () => seller.mcpServer());
