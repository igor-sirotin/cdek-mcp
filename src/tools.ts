import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CdekApiError, collectErrors, type CdekClient } from "./client.ts";
import * as s from "./schemas.ts";

export type ToolDeps = {
  client: CdekClient;
  readOnly: boolean;
  /** If set, print forms are also written here. Otherwise they are only returned inline. */
  downloadDir?: string;
  /** Overridable for tests. */
  sleep?: (ms: number) => Promise<void>;
};

type Json = Record<string, unknown>;

const READ = { readOnlyHint: true, openWorldHint: true } as const;

function ok(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(err: unknown): CallToolResult {
  let text: string;
  if (err instanceof CdekApiError) {
    text = `${err.message}\n\n${typeof err.body === "string" ? err.body : JSON.stringify(err.body, null, 2)}`;
  } else {
    text = err instanceof Error ? err.message : String(err);
  }
  return { content: [{ type: "text", text }], isError: true };
}

async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const out = await fn();
    return (out as CallToolResult)?.content ? (out as CallToolResult) : ok(out);
  } catch (err) {
    return fail(err);
  }
}

function strip<T extends Json>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Compact view of a delivery point: the fields needed to pick one. */
function compactPoint(p: Json): Json {
  const loc = (p.location ?? {}) as Json;
  return strip({
    code: p.code,
    name: p.name,
    type: p.type,
    address: loc.address_full ?? loc.address,
    city: loc.city,
    city_code: loc.city_code,
    postal_code: loc.postal_code,
    latitude: loc.latitude,
    longitude: loc.longitude,
    work_time: p.work_time,
    nearest_station: p.nearest_station,
    address_comment: p.address_comment,
    weight_min: p.weight_min,
    weight_max: p.weight_max,
    is_handout: p.is_handout,
    is_reception: p.is_reception,
    have_cash: p.have_cash,
    have_cashless: p.have_cashless,
    allowed_cod: p.allowed_cod,
  });
}

/** Order entity with the fields a person usually asks about pulled to the top. */
function summarizeOrder(res: Json): Json {
  const e = (res.entity ?? {}) as Json;
  const statuses = (e.statuses ?? []) as Json[];
  return {
    summary: strip({
      uuid: e.uuid,
      cdek_number: e.cdek_number,
      number: e.number,
      tariff_code: e.tariff_code,
      current_status: statuses[0],
      from: (e.from_location as Json)?.city ?? e.shipment_point,
      to: (e.to_location as Json)?.city ?? e.delivery_point,
      delivery_point: e.delivery_point,
      recipient: (e.recipient as Json)?.name,
      delivery_date: (e.delivery_detail as Json)?.date,
      errors: collectErrors(res),
    }),
    status_history: statuses,
    order: e,
    requests: res.requests,
  };
}

async function resolveOrderUuid(client: CdekClient, ref: { uuid?: string; cdek_number?: string }): Promise<string> {
  if (ref.uuid) return ref.uuid;
  if (!ref.cdek_number) throw new Error("Pass uuid or cdek_number");
  const res = await client.request<Json>("/orders", { query: { cdek_number: ref.cdek_number } });
  const uuid = (res.entity as Json | undefined)?.uuid;
  if (typeof uuid !== "string") throw new Error(`No order found for cdek_number ${ref.cdek_number}`);
  return uuid;
}

/** Polls an entity until its CREATE request is SUCCESSFUL or INVALID (CDEK validates asynchronously). */
async function pollCreate(client: CdekClient, path: string, sleep: (ms: number) => Promise<void>): Promise<Json | undefined> {
  let last: Json | undefined;
  for (let i = 0; i < 8; i++) {
    await sleep(1000);
    last = await client.request<Json>(path);
    const create = ((last.requests ?? []) as Json[]).find((r) => r.type === "CREATE");
    if (create && (create.state === "SUCCESSFUL" || create.state === "INVALID")) break;
  }
  return last;
}

export function registerTools(server: McpServer, deps: ToolDeps): void {
  const { client } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  // ---- Locations ----

  server.registerTool(
    "cdek_suggest_cities",
    {
      title: "Suggest CDEK cities",
      description:
        "Fuzzy-search cities by name and return their CDEK city codes. Use this first to turn a city name into the `code` that other tools expect.",
      inputSchema: {
        name: z.string().min(1).describe("City name or its beginning, any language CDEK knows (e.g. 'Москва', 'Moscow')"),
        country_code: z.string().length(2).optional().describe("ISO 3166-1 alpha-2, e.g. RU"),
      },
      annotations: READ,
    },
    (args) => run(() => client.request("/location/suggest/cities", { query: args })),
  );

  server.registerTool(
    "cdek_find_cities",
    {
      title: "Find CDEK cities",
      description: "List cities from the CDEK directory by exact filters (name, postal code, region, country).",
      inputSchema: {
        city: z.string().optional().describe("Exact city name"),
        postal_code: z.string().optional(),
        country_codes: z.array(z.string().length(2)).optional(),
        region_code: z.number().int().optional(),
        code: z.number().int().optional().describe("CDEK city code"),
        fias_guid: z.string().optional(),
        size: z.number().int().min(1).max(500).default(20),
        page: z.number().int().min(0).optional(),
        lang: s.lang,
      },
      annotations: READ,
    },
    (args) => run(() => client.request("/location/cities", { query: args })),
  );

  // ---- Delivery points ----

  server.registerTool(
    "cdek_find_delivery_points",
    {
      title: "Find CDEK pickup points",
      description:
        "Find CDEK pickup points (PVZ) and parcel lockers (POSTAMAT) by city code, postal code or point code. Returns a compact list unless `full` is set.",
      inputSchema: {
        city_code: z.number().int().optional().describe("CDEK city code"),
        postal_code: z.string().optional(),
        code: z.string().optional().describe("Exact point code, e.g. MSK123"),
        country_code: z.string().length(2).optional(),
        type: z.enum(["PVZ", "POSTAMAT", "ALL"]).optional(),
        is_handout: z.boolean().optional().describe("Point hands out parcels"),
        is_reception: z.boolean().optional().describe("Point accepts parcels from senders"),
        allowed_cod: z.boolean().optional().describe("Cash on delivery allowed"),
        have_cashless: z.boolean().optional(),
        weight_max: z.number().int().optional().describe("Point must accept at least this weight, kg"),
        lang: s.lang,
        size: z.number().int().min(1).max(1000).default(30).describe("Max points to return"),
        page: z.number().int().min(0).optional(),
        full: z.boolean().default(false).describe("Return the raw CDEK objects instead of the compact view"),
      },
      annotations: READ,
    },
    ({ full, ...query }) =>
      run(async () => {
        const points = await client.request<Json[]>("/deliverypoints", { query });
        const list = Array.isArray(points) ? points : [];
        return { count: list.length, points: full ? list : list.map(compactPoint) };
      }),
  );

  // ---- Calculator ----

  const calcBase = {
    from_location: s.location,
    to_location: s.location,
    packages: z.array(s.calcPackage).min(1),
    type: z.union([z.literal(1), z.literal(2)]).optional().describe("1 = online store (contract default), 2 = regular delivery"),
    date: z.string().optional().describe("Planned handover date-time, ISO 8601 with offset"),
    currency: z.number().int().optional().describe("CDEK currency code; default is the contract currency"),
    lang: s.lang,
  };

  server.registerTool(
    "cdek_calculate_tariffs",
    {
      title: "Compare CDEK tariffs",
      description:
        "Calculate price and delivery time for all tariffs available between two locations. Results are sorted by price. Use cdek_calculate_tariff for one tariff with extra services.",
      inputSchema: calcBase,
      annotations: READ,
    },
    (args) =>
      run(async () => {
        const res = await client.request<Json>("/calculator/tarifflist", { method: "POST", body: args });
        const tariffs = ((res.tariff_codes ?? []) as Json[]).slice().sort(
          (a, b) => Number(a.delivery_sum ?? Infinity) - Number(b.delivery_sum ?? Infinity),
        );
        return { ...res, tariff_codes: tariffs };
      }),
  );

  server.registerTool(
    "cdek_calculate_tariff",
    {
      title: "Calculate one CDEK tariff",
      description: "Calculate price and delivery time for one tariff code, optionally with additional services.",
      inputSchema: {
        tariff_code: z.number().int().describe("CDEK tariff code, e.g. 136 (warehouse-warehouse), 137 (warehouse-door)"),
        services: z.array(s.service).optional(),
        ...calcBase,
      },
      annotations: READ,
    },
    (args) => run(() => client.request("/calculator/tariff", { method: "POST", body: args })),
  );

  // ---- Orders (read) ----

  server.registerTool(
    "cdek_get_order",
    {
      title: "Get CDEK order / track parcel",
      description:
        "Get an order and its status history by CDEK tracking number, order UUID, or your own order number (im_number). Works for tracking parcels created under this account.",
      inputSchema: {
        ...s.orderRef,
        im_number: z.string().optional().describe("Order number in your own system"),
      },
      annotations: READ,
    },
    ({ uuid, cdek_number, im_number }) =>
      run(async () => {
        let res: Json;
        if (uuid) res = await client.request<Json>(`/orders/${encodeURIComponent(uuid)}`);
        else if (cdek_number) res = await client.request<Json>("/orders", { query: { cdek_number } });
        else if (im_number) res = await client.request<Json>("/orders", { query: { im_number } });
        else throw new Error("Pass one of uuid, cdek_number, im_number");
        return summarizeOrder(res);
      }),
  );

  if (deps.readOnly) return;

  // ---- Orders (write) ----

  server.registerTool(
    "cdek_create_order",
    {
      title: "Create CDEK order",
      description:
        "Register a shipment with CDEK. This creates a real order on the account (in production it can be billed). " +
        "For a warehouse (PVZ) end use shipment_point / delivery_point codes; for a door end use from_location / to_location with an address. " +
        "Waits briefly for CDEK to validate and returns the tracking number or validation errors. " +
        "The tariff must match the order type: online-store tariffs (e.g. 136-139, 480-483 'Посылка'/'Экспресс') need type 1 with packages[].items; " +
        "for type 2 CDEK also requires sender.company and packages[].comment (contents description).",
      inputSchema: {
        tariff_code: z.number().int(),
        type: z.union([z.literal(1), z.literal(2)]).optional().describe("1 = online store, 2 = regular delivery"),
        number: z.string().optional().describe("Your own order number (online-store orders)"),
        comment: z.string().optional(),
        shipment_point: z.string().optional().describe("Sender drop-off point code (instead of from_location)"),
        delivery_point: z.string().optional().describe("Recipient pickup point code (instead of to_location)"),
        from_location: s.location.optional(),
        to_location: s.location.optional(),
        sender: s.contact.optional(),
        recipient: s.contact,
        packages: z.array(s.orderPackage).min(1),
        services: z.array(s.service).optional(),
        delivery_recipient_cost: s.money.optional().describe("Delivery fee to collect from the recipient"),
        print: z.enum(["WAYBILL", "BARCODE"]).optional().describe("Ask CDEK to generate a print form with the order"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    (args) =>
      run(async () => {
        const created = await client.request<Json>("/orders", { method: "POST", body: args });
        const uuid = (created.entity as Json | undefined)?.uuid;
        const createErrors = collectErrors(created);
        if (typeof uuid !== "string" || createErrors.length > 0) {
          return { created: false, errors: createErrors, response: created };
        }
        // Validation is asynchronous: poll until the CREATE request settles.
        const last = await pollCreate(client, `/orders/${uuid}`, sleep);
        const out = last ? summarizeOrder(last) : { response: created };
        return { created: true, uuid, ...out };
      }),
  );

  server.registerTool(
    "cdek_cancel_order",
    {
      title: "Delete CDEK order",
      description: "Delete (cancel) an order that has not been handed over to CDEK yet. Cannot be undone.",
      inputSchema: s.orderRef,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    (ref) =>
      run(async () => {
        const uuid = await resolveOrderUuid(client, ref);
        return client.request(`/orders/${uuid}`, { method: "DELETE" });
      }),
  );

  server.registerTool(
    "cdek_print_form",
    {
      title: "Download CDEK waybill or barcode",
      description:
        "Generate a waybill (invoice) or package barcode PDF for one or more orders. The PDF is returned in the result as an embedded resource" +
        (deps.downloadDir ? ` and also saved to ${deps.downloadDir}.` : "."),
      inputSchema: {
        kind: z.enum(["waybill", "barcode"]),
        orders: z
          .array(z.object(s.orderRef))
          .min(1)
          .max(100)
          .describe("Orders to include, each by uuid or cdek_number"),
        copy_count: z.number().int().min(1).max(4).optional(),
        format: z.enum(["A4", "A5", "A6", "A7"]).optional().describe("Barcode page format"),
        lang: z.enum(["RUS", "ENG"]).optional().describe("Barcode language"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ kind, orders, ...opts }) =>
      run(async () => {
        const path = kind === "waybill" ? "/print/orders" : "/print/barcodes";
        const body = strip({
          orders: orders.map((o) =>
            o.uuid ? { order_uuid: o.uuid } : { cdek_number: o.cdek_number ? Number(o.cdek_number) : undefined },
          ),
          copy_count: opts.copy_count,
          format: kind === "barcode" ? opts.format : undefined,
          lang: kind === "barcode" ? opts.lang : undefined,
        });
        const created = await client.request<Json>(path, { method: "POST", body });
        const formUuid = (created.entity as Json | undefined)?.uuid;
        if (typeof formUuid !== "string") throw new Error(`CDEK did not return a print form uuid: ${collectErrors(created).join("; ")}`);

        let url: string | undefined;
        let lastStatus: unknown;
        for (let i = 0; i < 15 && !url; i++) {
          await sleep(i === 0 ? 1000 : 2000);
          const form = await client.request<Json>(`${path}/${formUuid}`);
          const e = (form.entity ?? {}) as Json;
          const statuses = (e.statuses ?? []) as Json[];
          lastStatus = statuses[statuses.length - 1] ?? statuses[0];
          if (statuses.some((st) => st.code === "INVALID")) {
            throw new Error(`Print form failed: ${JSON.stringify(statuses)} ${collectErrors(form).join("; ")}`);
          }
          if (typeof e.url === "string") url = e.url;
        }
        if (!url) throw new Error(`Print form ${formUuid} not ready yet (last status ${JSON.stringify(lastStatus)}). Try again later.`);

        const { data } = await client.download(url);
        const ids = orders.map((o) => o.cdek_number ?? o.uuid).join("_").slice(0, 80);
        const name = `cdek-${kind}-${ids}.pdf`;
        let file: string | undefined;
        if (deps.downloadDir) {
          await mkdir(deps.downloadDir, { recursive: true });
          file = join(deps.downloadDir, name);
          await writeFile(file, data);
        }
        const result: CallToolResult = {
          content: [
            { type: "text", text: JSON.stringify(strip({ name, file, bytes: data.length, print_form_uuid: formUuid }), null, 2) },
            {
              type: "resource",
              resource: { uri: `cdek://print/${formUuid}/${name}`, mimeType: "application/pdf", blob: data.toString("base64") },
            },
          ],
        };
        return result;
      }),
  );

  server.registerTool(
    "cdek_call_courier",
    {
      title: "Call CDEK courier",
      description:
        "Request a CDEK courier to pick up a parcel. Either reference an existing order (cdek_number/order_uuid) or describe the cargo and pickup address. " +
        "Only works for door-pickup tariffs (дверь-…); orders on warehouse-start tariffs like 136 are rejected. Waits for CDEK validation and returns errors if any.",
      inputSchema: {
        cdek_number: z.string().optional(),
        order_uuid: z.string().uuid().optional(),
        intake_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD"),
        intake_time_from: z.string().regex(/^\d{2}:\d{2}$/).describe("HH:MM, local time of the pickup city"),
        intake_time_to: z.string().regex(/^\d{2}:\d{2}$/).describe("HH:MM, window at least 3 hours"),
        lunch_time_from: z.string().optional(),
        lunch_time_to: z.string().optional(),
        name: z.string().optional().describe("Cargo description (required without an order)"),
        weight: z.number().int().positive().optional().describe("grams (required without an order)"),
        length: z.number().int().positive().optional(),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
        comment: z.string().optional(),
        sender: s.contact.optional(),
        from_location: s.location.optional(),
        need_call: z.boolean().optional().describe("Courier calls the sender before arriving"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ cdek_number, ...rest }) =>
      run(async () => {
        const body = strip({ ...rest, cdek_number: cdek_number ? Number(cdek_number) : undefined });
        const res = await client.request<Json>("/intakes", { method: "POST", body });
        const uuid = (res.entity as Json | undefined)?.uuid;
        if (typeof uuid !== "string") return { created: false, errors: collectErrors(res), response: res };
        // Like orders, intakes are validated asynchronously.
        const last = await pollCreate(client, `/intakes/${uuid}`, sleep);
        const e = (last?.entity ?? {}) as Json;
        return {
          created: true,
          intake_uuid: uuid,
          intake_number: e.intake_number,
          current_status: ((e.statuses ?? []) as Json[])[0],
          errors: last ? collectErrors(last) : [],
          intake: e,
        };
      }),
  );
}
