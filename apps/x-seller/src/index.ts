// Starts the X seller. It reads the config, creates all the objects and starts the HTTP server.

import {
  costReporter,
  FourMicaBilling,
  loadConfig,
  proxyClient,
  serveMcp,
} from "@4mica/mcp-seller";
import { ToolCatalog } from "./catalog.js";
import { XRpc } from "./rpc.js";
import { XSeller } from "./server.js";
import { fetchSpec } from "./spec.js";
import { XMcp } from "./x-mcp.js";

const config = loadConfig(3021);
const proxy = { baseUrl: config.PROXY_URL, token: config.PROXY_TOKEN };

const rpc = new XRpc(
  // Must be longer than the proxy's own 60 s timeout for X.
  proxyClient({ ...proxy, provider: "x", timeoutMs: 70_000 }),
  costReporter(proxy),
);
const x = new XMcp(rpc, new ToolCatalog(rpc, fetchSpec));
const seller = new XSeller(await FourMicaBilling.create("x", config), x);

setInterval(() => seller.retryRefunds(), 60_000);
serveMcp("X", config, () => seller.mcpServer());
