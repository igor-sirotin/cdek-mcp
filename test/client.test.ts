import assert from "node:assert/strict";
import { test } from "node:test";
import { CdekApiError, CdekClient } from "../src/client.ts";
import { BASE, fakeCdek } from "./fake-cdek.ts";

const cfg = { clientId: "id", clientSecret: "secret", baseUrl: BASE };

test("fetches a token once and reuses it", async () => {
  const fake = fakeCdek({ "GET /location/cities": () => ({ json: [] }) });
  const client = new CdekClient(cfg, fake.fetchFn);
  await client.request("/location/cities");
  await client.request("/location/cities");
  assert.equal(fake.tokens(), 1);
  const tokenCall = fake.calls[0]!;
  assert.deepEqual(tokenCall.body, { grant_type: "client_credentials", client_id: "id", client_secret: "secret" });
  assert.equal(fake.calls[1]!.auth, "Bearer tok1");
});

test("refreshes the token after expiry", async () => {
  let now = 0;
  const fake = fakeCdek({ "GET /x": () => ({ json: {} }) });
  const client = new CdekClient(cfg, fake.fetchFn, () => now);
  await client.request("/x");
  now = 3600 * 1000;
  await client.request("/x");
  assert.equal(fake.tokens(), 2);
});

test("retries once on 401 with a fresh token", async () => {
  let first = true;
  const fake = fakeCdek({
    "GET /x": () => {
      if (first) {
        first = false;
        return { status: 401, json: {} };
      }
      return { json: { ok: true } };
    },
  });
  const client = new CdekClient(cfg, fake.fetchFn);
  assert.deepEqual(await client.request("/x"), { ok: true });
  assert.equal(fake.tokens(), 2);
});

test("serializes query params and skips undefined", async () => {
  const fake = fakeCdek({ "GET /location/cities": () => ({ json: [] }) });
  const client = new CdekClient(cfg, fake.fetchFn);
  await client.request("/location/cities", { query: { city: "Москва", country_codes: ["RU", "KZ"], page: undefined } });
  const url = fake.calls[1]!.url;
  assert.equal(url.searchParams.get("city"), "Москва");
  assert.equal(url.searchParams.get("country_codes"), "RU,KZ");
  assert.equal(url.searchParams.has("page"), false);
});

test("surfaces CDEK error messages", async () => {
  const fake = fakeCdek({
    "POST /orders": () => ({
      status: 400,
      json: { requests: [{ state: "INVALID", errors: [{ code: "v2_field_is_empty", message: "recipient.name is empty" }] }] },
    }),
  });
  const client = new CdekClient(cfg, fake.fetchFn);
  await assert.rejects(client.request("/orders", { method: "POST", body: {} }), (err: unknown) => {
    assert.ok(err instanceof CdekApiError);
    assert.equal(err.status, 400);
    assert.match(err.message, /v2_field_is_empty: recipient.name is empty/);
    return true;
  });
});

test("refuses to send the token to another host", async () => {
  const fake = fakeCdek({});
  const client = new CdekClient(cfg, fake.fetchFn);
  await assert.rejects(client.download("https://evil.example.com/file.pdf"), /Refusing to send credentials/);
});
