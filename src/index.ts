#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.ts";
import { createServer } from "./server.ts";

async function main() {
  const config = loadConfig();
  const server = createServer(config);
  await server.connect(new StdioServerTransport());
  // stdout is the MCP channel; log to stderr only.
  console.error(`cdek-mcp: connected (${config.baseUrl}${config.readOnly ? ", read-only" : ""})`);
}

main().catch((err) => {
  console.error(`cdek-mcp: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
