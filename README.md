# cdek-mcp

Local (stdio) [MCP](https://modelcontextprotocol.io) server for the [CDEK](https://www.cdek.ru) delivery API v2, for Claude Desktop and other MCP clients.

It runs on your machine and talks to `api.cdek.ru` with your own API credentials. Print forms (waybills, barcodes) come back inside the tool result as embedded PDF resources; writing them to disk is opt-in.

## Tools

| Tool | What it does | Writes |
| --- | --- | --- |
| `cdek_suggest_cities` | City name → CDEK city code | |
| `cdek_find_cities` | Search the city directory by exact filters | |
| `cdek_find_delivery_points` | Pickup points (PVZ) and parcel lockers by city, postal code or point code; compact output by default | |
| `cdek_calculate_tariffs` | Price and delivery time for every available tariff, sorted by price | |
| `cdek_calculate_tariff` | One tariff, optionally with extra services | |
| `cdek_get_order` | Order details and status history by tracking number, UUID or your own order number | |
| `cdek_create_order` | Register a shipment; waits for CDEK validation and returns the tracking number or errors | yes |
| `cdek_cancel_order` | Delete an order that hasn't been handed over yet | yes, destructive |
| `cdek_print_form` | Generate a waybill or barcode PDF; returned inline in the tool result, optionally also saved to `CDEK_DOWNLOAD_DIR` | yes (creates a print job) |
| `cdek_call_courier` | Request a courier pickup | yes |

Write tools carry MCP annotations (`readOnlyHint: false`, `destructiveHint` on delete), so Claude Desktop asks before running them. Set `CDEK_READ_ONLY=true` to not register them at all.

Units follow the CDEK API: weight in grams, dimensions in centimetres.

## Credentials

Create API keys in the CDEK business account: [lk.cdek.ru](https://lk.cdek.ru) → Интеграция → API keys (requires a contract). You get an **account** (`client_id`) and a **secure password** (`client_secret`).

CDEK's public sandbox (`CDEK_ENV=test`, `api.edu.cdek.ru`) works with the test credentials CDEK publishes in its docs:

```
CDEK_CLIENT_ID=wqGwiQx0gg8mLtiEKsUinjVSICCjtTEP
CDEK_CLIENT_SECRET=RmAmgvSgSl1yirlz9QupbzOJVqhCxcP5
```

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `CDEK_CLIENT_ID` | required | API account |
| `CDEK_CLIENT_SECRET` | required | API secure password |
| `CDEK_ENV` | `prod` | `prod` (`api.cdek.ru`) or `test` (`api.edu.cdek.ru`) |
| `CDEK_BASE_URL` | | Override the API base URL entirely |
| `CDEK_READ_ONLY` | `false` | `true` registers only lookup/calculate/track tools |
| `CDEK_DOWNLOAD_DIR` | unset | If set, `cdek_print_form` also writes PDFs here. Unset: PDFs only come back inline |

## Install

Requires Node.js 22.18 or newer.

```sh
git clone https://github.com/igor-sirotin/cdek-mcp.git ~/src/cdek-mcp
cd ~/src/cdek-mcp
npm ci            # also builds dist/ via the prepare script
```

## Claude Desktop

Settings → Developer → Edit Config opens `claude_desktop_config.json`
(macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`, Windows: `%APPDATA%\Claude\claude_desktop_config.json`). Add:

```json
{
  "mcpServers": {
    "cdek": {
      "command": "node",
      "args": ["/Users/you/src/cdek-mcp/dist/index.js"],
      "env": {
        "CDEK_CLIENT_ID": "your-account",
        "CDEK_CLIENT_SECRET": "your-secure-password",
        "CDEK_ENV": "prod"
      }
    }
  }
}
```

Use an absolute path, and the absolute path to `node` if Claude Desktop can't find it (`which node`; common with nvm/fnm). Restart Claude Desktop. The server's logs are in `~/Library/Logs/Claude/mcp-server-cdek.log` on macOS.

Orders contain names, phone numbers and addresses of senders and recipients. They go to CDEK and, as tool input and output, to the AI client you connect and its model provider. The server itself keeps nothing, apart from PDFs in `CDEK_DOWNLOAD_DIR` if you set it.

The config file holds the secret in plain text. It stays on your machine; don't commit it anywhere.

Try: "How much is it to send a 1.5 kg box 20×15×10 cm from Moscow to Kazan with CDEK?" or "Where is my parcel 1234567890?"

## Development

```sh
npm run typecheck
npm test          # node:test against an in-process fake of the CDEK API, no network
npm run build
npm run inspect   # MCP Inspector against dist/ (set the env vars first)
```

Sources: `src/client.ts` (OAuth token cache, retries once on 401, refuses to send the token to other hosts), `src/tools.ts` (tool definitions), `src/schemas.ts` (zod input schemas), `src/index.ts` (stdio entry point).

API reference: [apidoc.cdek.ru](https://apidoc.cdek.ru).

## License

[Apache License 2.0](LICENSE).

Not affiliated with, endorsed by or connected to CDEK. The name is used only to say which API this works with.
