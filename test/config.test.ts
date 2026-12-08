import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";

test("requires credentials", () => {
  assert.throws(() => loadConfig({}), /CDEK_CLIENT_ID/);
});

test("defaults to production, writable, ~/Downloads", () => {
  const c = loadConfig({ CDEK_CLIENT_ID: "a", CDEK_CLIENT_SECRET: "b" });
  assert.equal(c.baseUrl, "https://api.cdek.ru/v2");
  assert.equal(c.readOnly, false);
  assert.equal(c.downloadDir, join(homedir(), "Downloads"));
});

test("test env, read-only, custom dir", () => {
  const c = loadConfig({
    CDEK_CLIENT_ID: "a",
    CDEK_CLIENT_SECRET: "b",
    CDEK_ENV: "test",
    CDEK_READ_ONLY: "true",
    CDEK_DOWNLOAD_DIR: "~/cdek",
  });
  assert.equal(c.baseUrl, "https://api.edu.cdek.ru/v2");
  assert.equal(c.readOnly, true);
  assert.equal(c.downloadDir, join(homedir(), "cdek"));
});

test("rejects unknown env", () => {
  assert.throws(() => loadConfig({ CDEK_CLIENT_ID: "a", CDEK_CLIENT_SECRET: "b", CDEK_ENV: "staging" }), /CDEK_ENV/);
});
