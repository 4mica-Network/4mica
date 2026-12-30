import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Config } from "./config.js";

/** Creates a new MCP server for each request, so no session is kept. */
export function serveMcp(
  name: string,
  config: Config,
  mcpServer: () => Pick<McpServer, "connect" | "close">,
) {
  const app = createMcpExpressApp({ host: config.HOST });
  app.post("/mcp", async (req, res) => {
    const mcp = mcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => {
      transport.close();
      mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.listen(config.PORT, config.HOST, () => {
    console.log(
      `${name} seller on http://${config.HOST}:${config.PORT}/mcp, paid to ${config.signer.address}`,
    );
  });
}
