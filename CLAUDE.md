# cdek-mcp

Local stdio MCP server for the CDEK API v2 (TypeScript, `@modelcontextprotocol/sdk`, zod). Used from Claude Desktop.

- `npm ci`, `npm run typecheck`, `npm test`, `npm run build`. CI runs all of them on PRs.
- Tests run TypeScript directly with Node's type stripping (`node --test`), against `test/fake-cdek.ts`; never hit the real API in tests.
- Relative imports use `.ts` extensions; `tsc` rewrites them to `.js` in `dist/`. Only erasable TS syntax (no enums, no parameter properties).
- stdout is the MCP channel: log to stderr only.
- Credentials come from env vars only. Never commit real keys (the public CDEK sandbox keys in the README are fine).
- Tools that change state on the account must set `readOnlyHint: false` (and `destructiveHint` where applicable) and must not register when `CDEK_READ_ONLY` is set.
- Changes go through PRs against `main`.
