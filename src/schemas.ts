import { z } from "zod";

export const location = z
  .object({
    code: z.number().int().optional().describe("CDEK city code (from cdek_suggest_cities / cdek_find_cities). Preferred."),
    postal_code: z.string().optional(),
    country_code: z.string().length(2).optional().describe("ISO 3166-1 alpha-2, e.g. RU"),
    city: z.string().optional(),
    fias_guid: z.string().optional(),
    address: z.string().optional().describe("Street address; required for door delivery/pickup in orders"),
    longitude: z.number().optional(),
    latitude: z.number().optional(),
  })
  .describe("Location. Give at least a CDEK city code, or postal_code + country_code, or a full address string.");

export const calcPackage = z.object({
  weight: z.number().int().positive().describe("Weight in grams"),
  length: z.number().int().positive().optional().describe("cm"),
  width: z.number().int().positive().optional().describe("cm"),
  height: z.number().int().positive().optional().describe("cm"),
});

export const service = z.object({
  code: z.string().describe("Additional service code, e.g. INSURANCE, TAKE_SENDER, DELIV_RECEIVER"),
  parameter: z.string().optional(),
});

export const phone = z.object({
  number: z.string().describe("International format, e.g. +79001234567"),
  additional: z.string().optional(),
});

export const contact = z.object({
  name: z.string(),
  company: z.string().optional(),
  email: z.string().optional(),
  phones: z.array(phone).optional(),
  contragent_type: z.enum(["LEGAL_ENTITY", "INDIVIDUAL"]).optional(),
  tin: z.string().optional(),
});

export const money = z.object({
  value: z.number().describe("Amount to collect from the recipient (cash on delivery); 0 if prepaid"),
  vat_sum: z.number().optional(),
  vat_rate: z.number().optional(),
});

export const item = z.object({
  name: z.string(),
  ware_key: z.string().describe("SKU / article"),
  payment: money,
  cost: z.number().describe("Declared value per unit"),
  weight: z.number().int().positive().describe("Weight per unit, grams"),
  amount: z.number().int().positive(),
  url: z.string().optional(),
});

export const orderPackage = z.object({
  number: z.string().describe("Package number within the order, e.g. '1'"),
  weight: z.number().int().positive().describe("Total package weight in grams"),
  length: z.number().int().positive().optional().describe("cm"),
  width: z.number().int().positive().optional().describe("cm"),
  height: z.number().int().positive().optional().describe("cm"),
  comment: z.string().optional(),
  items: z.array(item).optional().describe("Required for online-store orders (type 1)"),
});

export const lang = z.enum(["rus", "eng", "zho"]).optional().describe("Response language");

export const orderRef = {
  uuid: z.string().uuid().optional().describe("Order UUID in CDEK"),
  cdek_number: z.string().optional().describe("CDEK tracking number"),
};
