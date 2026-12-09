import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createServer } from "../src/server.ts";
import { BASE, fakeCdek } from "./fake-cdek.ts";

async function connect(fetchFn: typeof fetch, opts: { readOnly?: boolean; downloadDir?: string } = {}) {
  const server = createServer(
    { clientId: "id", clientSecret: "s", baseUrl: BASE, readOnly: opts.readOnly ?? false, downloadDir: opts.downloadDir },
    fetchFn,
    async () => {},
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const res = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const text = (res.content[0] as { text: string }).text;
  return { isError: res.isError ?? false, text, json: res.isError ? undefined : JSON.parse(text) };
}

test("lists all tools, or only read tools in read-only mode", async () => {
  const fake = fakeCdek({});
  const all = (await (await connect(fake.fetchFn)).listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(all, [
    "cdek_calculate_tariff",
    "cdek_calculate_tariffs",
    "cdek_call_courier",
    "cdek_cancel_order",
    "cdek_create_order",
    "cdek_find_cities",
    "cdek_find_delivery_points",
    "cdek_get_order",
    "cdek_print_form",
    "cdek_suggest_cities",
  ]);
  const ro = (await (await connect(fake.fetchFn, { readOnly: true })).listTools()).tools;
  assert.ok(ro.every((t) => t.annotations?.readOnlyHint === true));
  assert.equal(ro.length, 6);
});

test("cdek_calculate_tariffs posts the request and sorts by price", async () => {
  const fake = fakeCdek({
    "POST /calculator/tarifflist": () => ({
      json: {
        tariff_codes: [
          { tariff_code: 137, delivery_sum: 900, period_min: 2, period_max: 3 },
          { tariff_code: 136, delivery_sum: 500, period_min: 2, period_max: 4 },
        ],
      },
    }),
  });
  const client = await connect(fake.fetchFn);
  const res = await call(client, "cdek_calculate_tariffs", {
    from_location: { code: 44 },
    to_location: { code: 137 },
    packages: [{ weight: 1500, length: 20, width: 15, height: 10 }],
  });
  assert.equal(res.isError, false);
  assert.deepEqual(res.json.tariff_codes.map((t: { tariff_code: number }) => t.tariff_code), [136, 137]);
  const sent = fake.calls.find((c) => c.url.pathname.endsWith("/tarifflist"))!;
  assert.deepEqual(sent.body, {
    from_location: { code: 44 },
    to_location: { code: 137 },
    packages: [{ weight: 1500, length: 20, width: 15, height: 10 }],
  });
});

test("input validation rejects bad weights before calling CDEK", async () => {
  const fake = fakeCdek({});
  const client = await connect(fake.fetchFn);
  const res = await call(client, "cdek_calculate_tariffs", {
    from_location: { code: 44 },
    to_location: { code: 137 },
    packages: [{ weight: -1 }],
  });
  assert.equal(res.isError, true);
  assert.equal(fake.calls.length, 0);
});

test("cdek_find_delivery_points returns a compact list", async () => {
  const fake = fakeCdek({
    "GET /deliverypoints": () => ({
      json: [
        {
          code: "MSK1",
          name: "Тверская",
          type: "PVZ",
          location: { city: "Москва", city_code: 44, address_full: "Москва, Тверская 1", latitude: 55.7, longitude: 37.6 },
          work_time: "Пн-Пт 10:00-20:00",
          phones: [{ number: "+7" }],
          office_image_list: [{ url: "x" }],
        },
      ],
    }),
  });
  const client = await connect(fake.fetchFn);
  const res = await call(client, "cdek_find_delivery_points", { city_code: 44, type: "PVZ" });
  assert.equal(res.json.count, 1);
  assert.deepEqual(Object.keys(res.json.points[0]).sort(), ["address", "city", "city_code", "code", "latitude", "longitude", "name", "type", "work_time"].sort());
  const sent = fake.calls.find((c) => c.url.pathname.endsWith("/deliverypoints"))!;
  assert.equal(sent.url.searchParams.get("city_code"), "44");
  assert.equal(sent.url.searchParams.get("size"), "30");
  assert.equal(sent.url.searchParams.has("full"), false);
});

test("cdek_get_order by tracking number summarizes status", async () => {
  const fake = fakeCdek({
    "GET /orders": (c) => {
      assert.equal(c.url.searchParams.get("cdek_number"), "1234567890");
      return {
        json: {
          entity: {
            uuid: "72753031-0000-0000-0000-000000000001",
            cdek_number: "1234567890",
            tariff_code: 136,
            to_location: { city: "Казань" },
            recipient: { name: "Иван" },
            statuses: [
              { code: "ACCEPTED_AT_PICK_UP_POINT", name: "Принят в пункте выдачи", date_time: "2026-12-07T10:00:00+0300" },
              { code: "CREATED", name: "Создан", date_time: "2026-12-05T10:00:00+0300" },
            ],
          },
          requests: [{ type: "CREATE", state: "SUCCESSFUL" }],
        },
      };
    },
  });
  const client = await connect(fake.fetchFn);
  const res = await call(client, "cdek_get_order", { cdek_number: "1234567890" });
  assert.equal(res.json.summary.current_status.code, "ACCEPTED_AT_PICK_UP_POINT");
  assert.equal(res.json.summary.to, "Казань");
  assert.equal(res.json.status_history.length, 2);
});

test("cdek_create_order waits for validation and reports errors", async () => {
  const uuid = "72753031-0000-0000-0000-000000000002";
  let polls = 0;
  const fake = fakeCdek({
    "POST /orders": () => ({ status: 202, json: { entity: { uuid }, requests: [{ type: "CREATE", state: "ACCEPTED" }] } }),
    [`GET /orders/${uuid}`]: () => {
      polls++;
      return polls < 2
        ? { json: { entity: { uuid }, requests: [{ type: "CREATE", state: "WAITING" }] } }
        : {
            json: {
              entity: { uuid },
              requests: [{ type: "CREATE", state: "INVALID", errors: [{ code: "v2_bad_phone", message: "phone invalid" }] }],
            },
          };
    },
  });
  const client = await connect(fake.fetchFn);
  const res = await call(client, "cdek_create_order", {
    tariff_code: 136,
    shipment_point: "MSK1",
    delivery_point: "KZN1",
    recipient: { name: "Иван", phones: [{ number: "123" }] },
    packages: [{ number: "1", weight: 1000 }],
  });
  assert.equal(res.json.created, true);
  assert.equal(polls, 2);
  assert.deepEqual(res.json.summary.errors, ["v2_bad_phone: phone invalid"]);
});

test("cdek_cancel_order resolves uuid from tracking number", async () => {
  const uuid = "72753031-0000-0000-0000-000000000003";
  const fake = fakeCdek({
    "GET /orders": () => ({ json: { entity: { uuid } } }),
    [`DELETE /orders/${uuid}`]: () => ({ status: 202, json: { entity: { uuid }, requests: [{ type: "DELETE", state: "ACCEPTED" }] } }),
  });
  const client = await connect(fake.fetchFn);
  const res = await call(client, "cdek_cancel_order", { cdek_number: "111" });
  assert.equal(res.isError, false);
  assert.ok(fake.calls.some((c) => c.method === "DELETE"));
});

function printFake(formUuid: string) {
  let polls = 0;
  return fakeCdek({
    "POST /print/orders": (c) => {
      assert.deepEqual(c.body, { orders: [{ cdek_number: 1234567890 }], copy_count: 2 });
      return { status: 202, json: { entity: { uuid: formUuid } } };
    },
    [`GET /print/orders/${formUuid}`]: () => {
      polls++;
      return polls < 2
        ? { json: { entity: { uuid: formUuid, statuses: [{ code: "ACCEPTED" }] } } }
        : { json: { entity: { uuid: formUuid, url: `${BASE}/print/orders/${formUuid}.pdf`, statuses: [{ code: "READY" }] } } };
    },
    [`GET /print/orders/${formUuid}.pdf`]: () => ({ bytes: new TextEncoder().encode("%PDF-1.4 fake") }),
  });
}

async function printRaw(client: Client) {
  return (await client.callTool({
    name: "cdek_print_form",
    arguments: { kind: "waybill", orders: [{ cdek_number: "1234567890" }], copy_count: 2 },
  })) as CallToolResult;
}

test("cdek_print_form returns the PDF inline and writes nothing by default", async () => {
  const formUuid = "72753031-0000-0000-0000-0000000000f0";
  const client = await connect(printFake(formUuid).fetchFn);
  const res = await printRaw(client);
  assert.equal(res.isError ?? false, false);
  const meta = JSON.parse((res.content[0] as { text: string }).text);
  assert.equal(meta.file, undefined);
  assert.equal(meta.name, "cdek-waybill-1234567890.pdf");
  const embedded = res.content[1] as { type: string; resource: { uri: string; mimeType: string; blob: string } };
  assert.equal(embedded.type, "resource");
  assert.equal(embedded.resource.mimeType, "application/pdf");
  assert.equal(embedded.resource.uri, `cdek://print/${formUuid}/cdek-waybill-1234567890.pdf`);
  assert.equal(Buffer.from(embedded.resource.blob, "base64").toString(), "%PDF-1.4 fake");
});

test("cdek_print_form also saves to CDEK_DOWNLOAD_DIR when set", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cdek-"));
  const client = await connect(printFake("72753031-0000-0000-0000-0000000000f1").fetchFn, { downloadDir: dir });
  const res = await printRaw(client);
  const meta = JSON.parse((res.content[0] as { text: string }).text);
  assert.equal(meta.file, join(dir, "cdek-waybill-1234567890.pdf"));
  assert.equal(await readFile(meta.file, "utf8"), "%PDF-1.4 fake");
  assert.equal(res.content[1]?.type, "resource");
});

test("API errors come back as tool errors", async () => {
  const fake = fakeCdek({
    "GET /location/suggest/cities": () => ({ status: 400, json: { errors: [{ code: "v2_bad_request", message: "nope" }] } }),
  });
  const client = await connect(fake.fetchFn);
  const res = await call(client, "cdek_suggest_cities", { name: "Мос" });
  assert.equal(res.isError, true);
  assert.match(res.text, /CDEK API 400.*v2_bad_request: nope/);
});

test("cdek_call_courier waits for validation and reports errors", async () => {
  const uuid = "72753031-0000-0000-0000-0000000000c0";
  const fake = fakeCdek({
    "POST /intakes": (c) => {
      assert.equal((c.body as { cdek_number: unknown }).cdek_number, 1110333562);
      return { status: 202, json: { entity: { uuid }, requests: [{ type: "CREATE", state: "ACCEPTED" }] } };
    },
    [`GET /intakes/${uuid}`]: () => ({
      json: {
        entity: { uuid, statuses: [{ code: "INVALID" }, { code: "ACCEPTED" }] },
        requests: [
          { type: "CREATE", state: "INVALID", errors: [{ code: "ve_tariff_mode_warehouse_unavailable", message: "not for this tariff" }] },
        ],
      },
    }),
  });
  const client = await connect(fake.fetchFn);
  const res = await call(client, "cdek_call_courier", {
    cdek_number: "1110333562",
    intake_date: "2026-12-10",
    intake_time_from: "10:00",
    intake_time_to: "15:00",
  });
  assert.equal(res.isError, false, res.text);
  assert.equal(res.json.current_status.code, "INVALID");
  assert.deepEqual(res.json.errors, ["ve_tariff_mode_warehouse_unavailable: not for this tariff"]);
});
