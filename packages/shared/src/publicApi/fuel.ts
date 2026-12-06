import { z } from "zod";
import type { FuelTransaction } from "../fuel.js";
import { recordId } from "../recordId.js";
import { v1DaySchema, v1InstantSchema } from "./envelope.js";

/**
 * `GET /v1/fuel-transactions` — fuel fills (INTEGRATION-API-PLAN API-4b).
 *
 * The product's contract for a fill is the `FuelTransaction` interface (`fuel.ts`, TypeScript only: the
 * fuel log reads PostgREST directly). This Zod schema is tied to it at compile time (`TiedTo`), as the
 * equipment schemas are, so neither can change without the other noticing.
 *
 * ── THE MONEY, WITH ITS CURRENCY (Q-API10 (a), 2026-12-06) ───────────────────────────────────────
 * D-API13 publishes money as a decimal string AND its currency. `total_cost` / `price_per_gal` are
 * `numeric` columns read as text (`::text`), so "540.10" is never 540.1 rounded through a float.
 * `currency` is DERIVED in the database from the fill's own EFS lines (migration 0727) — never a
 * constant typed here. A fill whose currency is not known (466 fills of Feb 2026, from before the
 * ingest stored `transaction_id`) publishes its money as null, not as a guess: `v1FuelMoney`.
 *
 * Also not published: `card_ref` (part of a fuel card's number), the fraud-scoring fields
 * (`case_*`, `has_anomaly`, risk levels — internal judgement, not a fact about the fill), and the
 * telematics reconciliation columns.
 */

/** A decimal as Postgres writes `numeric` as text: optional minus, digits, optional fraction. */
const MONEY = /^-?\d+(\.\d+)?$/;

type TiedTo<S extends z.ZodType, T> = z.output<S> extends Pick<T, Extract<keyof z.output<S>, keyof T>> ? (keyof z.output<S> extends keyof T ? true : never) : never;

const v1FuelTransactionFields = z.object({
  id: recordId(),
  vehicle_id: recordId().nullable().meta({ description: "`/v1/trucks` id; null when the fill is not matched to a truck." }),
  driver_id: recordId().nullable().meta({ description: "`/v1/drivers` id; null when not matched to a driver." }),
  fueled_at: v1InstantSchema.meta({ description: "When fuel was dispensed. Read `fueled_at_precision` first: for a `date` fill the time of day is a placeholder." }),
  fueled_at_precision: z.enum(["instant", "date"]).meta({
    description: "`instant`: fueled_at is the real time. `date`: the source gave only the day; use business_date and ignore fueled_at's time.",
  }),
  is_canonical: z.boolean().meta({
    description: "false on a duplicate record of a fill listed under another id: leave it out of totals. A fill can become a duplicate later, which moves its updated_at.",
  }),
  business_date: v1DaySchema.nullable().meta({ description: "The fill's day in the carrier's time zone, the day reports group it under." }),
  gallons: z.number().meta({ description: "US gallons." }),
  total_cost: z.string().regex(MONEY).nullable().meta({
    description: "What the fill cost, a decimal string in `currency` (e.g. \"540.10\"). Null when the source gave none, or when `currency` is null.",
  }),
  price_per_gal: z.string().regex(MONEY).nullable().meta({
    description: "Price per US gallon, a decimal string in `currency` (up to three decimals). Null when the source gave none, or when `currency` is null.",
  }),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable().meta({
    description: "ISO 4217 code of `total_cost` and `price_per_gal`, from the fuel card's own record of the purchase. Null when not known — the money is then withheld too.",
  }),
  odometer: z.number().nullable().meta({ description: "Odometer at the fill, miles; null when not reported." }),
  location_text: z.string().nullable(),
  state: z.string().nullable().meta({ description: "Two-letter state or province of the station." }),
  source: z.string().meta({ description: "Where the fill came from: a fuel-card feed, an import, or entered by hand." }),
  tank_type: z.string().meta({ description: "`tractor` (the truck's own tank) or `reefer` (a reefer trailer's)." }),
  created_at: v1InstantSchema,
  updated_at: v1InstantSchema,
});

export const v1FuelTransactionSchema = v1FuelTransactionFields.meta({ description: "One fuel fill." });
export type V1FuelTransaction = z.infer<typeof v1FuelTransactionSchema>;
/**
 * Tied to `FuelTransaction`, with three honest differences — the money is read as text (above), and: the five columns the fuel log never selects
 * are required here (`/v1` always selects them), and `tank_type` is any text, because the column has no
 * CHECK (the interface's `"tractor" | "reefer"` is what the writers send, not what the database keeps).
 */
type FuelRow = Omit<FuelTransaction, "tank_type" | "total_cost" | "price_per_gal"> &
  Required<Pick<FuelTransaction, "updated_at" | "business_date" | "fueled_at_precision" | "is_canonical" | "currency">> & {
    tank_type: string;
    // Money is the same column read as text (`::text`), so a string here — still tied by name.
    total_cost: string | null;
    price_per_gal: string | null;
  };
const fuelTied: TiedTo<typeof v1FuelTransactionFields, FuelRow> = true;
export const V1_FUEL_TIED = fuelTied;

/** The money columns, selected as text (`::text`) so no float ever touches them. */
const MONEY_COLUMNS: ReadonlySet<string> = new Set(["total_cost", "price_per_gal"]);
export const V1_FUEL_TRANSACTION_COLUMNS = Object.keys(v1FuelTransactionFields.shape)
  .map((k) => (MONEY_COLUMNS.has(k) ? `${k}::text` : k))
  .join(", ");

/**
 * The one rule for money on `/v1`: an amount is published only beside the currency it is in. A row
 * whose `currency` is null publishes null money, rather than a number a partner would read as dollars.
 */
export function v1FuelMoney<T extends Pick<V1FuelTransaction, "total_cost" | "price_per_gal" | "currency">>(row: T): T {
  return row.currency === null ? { ...row, total_cost: null, price_per_gal: null } : row;
}
