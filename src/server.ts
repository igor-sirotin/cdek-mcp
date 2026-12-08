import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CdekClient } from "./client.ts";
import type { Config } from "./config.ts";
import { registerTools } from "./tools.ts";

export const VERSION = "0.1.0";

export function createServer(config: Config, fetchFn: typeof fetch = fetch, sleep?: (ms: number) => Promise<void>): McpServer {
  const server = new McpServer(
    { name: "cdek", version: VERSION },
    {
      instructions:
        "CDEK (СДЭК) delivery API. Weights are in grams, dimensions in cm. " +
        "Resolve city names to CDEK city codes with cdek_suggest_cities before calculating or searching pickup points. " +
        "Creating, deleting orders and calling couriers act on the real account: confirm details with the user first.",
    },
  );
  const client = new CdekClient(config, fetchFn);
  registerTools(server, { client, readOnly: config.readOnly, downloadDir: config.downloadDir, sleep });
  return server;
}
