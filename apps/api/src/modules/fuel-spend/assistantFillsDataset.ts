/**
 * `query_data`'s first dataset (D-AIN13, 2026-11-30): every fuel fill, one row each — who, which truck,
 * where (brand, state, city, store), what tank, how much and what it cost.
 *
 * ── WHY THIS READ ────────────────────────────────────────────────────────────────────────────────
 * It is `fuel_spend_lines` — the fill-level read the Fuel Costs report already sums (0405). Its business
 * date is station-local (D-FC2), its org scope is `coalesce(p_org, …)` (D-FC1), its brand is the resolved
 * station's: each is a rule fixed once, and a second read of `fuel_transactions` here would restate them.
 * Measured on production 2026-11-30 (read-only): 366 days = 21,674 fills in 459 ms per call; 92 days =
 * 6,016 fills in 146 ms. Paged at 1,000 rows (PostgREST's cap), a year is 22 calls.
 *
 * ORG-SCOPED: `p_org` is passed on every call — the service role bypasses RLS, and a call without it
 * returns nothing (`fuel_spend_lines` fails closed).
 *
 * The catalogue below is what the model may name. A column of `fuel_spend_lines` not listed here
 * (quotes, staleness, station id) is not reachable through `query_data`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { BRAND_LABELS, DATA_CALENDAR_FIELDS, dataCalendarFields, type DataDataset, type DataRow } from "@silvicom/shared";
import { fetchAllPaged } from "../../lib/paging.js";

export const FUEL_FILLS_DATASET: DataDataset = {
  key: "fuel_fills",
  description:
    "Every fuel fill (EFS card purchase), one row each: date, truck, driver, station brand/state/city/store, " +
    "tank, gallons, cost. Use it for questions that combine these freely — which drivers buy at a brand, who " +
    "fuels most in a state, how often a truck fills, fills per weekday. NOT for fleet totals of fuel spend, " +
    "price per gallon, MPG or cost per mile: those have one official figure, use fuel_report.",
  fields: {
    date: { type: "date", description: "The fill's business date at the station, YYYY-MM-DD." },
    ...DATA_CALENDAR_FIELDS,
    truck: { type: "text", description: "Truck unit number as the fleet writes it, e.g. 748." },
    driver: { type: "text", description: "Driver's full name; empty when the fill carries no driver." },
    brand: {
      type: "text",
      description: `Station chain: ${Object.entries(BRAND_LABELS).map(([k, v]) => `${k} (${v})`).join(", ")}. Empty when the station was not identified.`,
    },
    state: { type: "text", description: "Two-letter state of the purchase." },
    city: { type: "text", description: "Station city (the vendor's text when the station was not identified)." },
    store: { type: "text", description: "The chain's store number, e.g. 340." },
    tank: { type: "text", description: "tractor or reefer. Most questions mean tractor fuel: filter tank = tractor." },
    gallons: { type: "number", description: "Gallons bought." },
    cost: { type: "number", description: "Dollars paid for the fill (net)." },
  },
};

const num = (v: unknown): number | null => (v == null ? null : Number(v));
const text = (v: unknown): string | null => (v == null || String(v).trim() === "" ? null : String(v));

export async function readFuelFills(admin: SupabaseClient, orgId: string, from: string, to: string): Promise<DataRow[]> {
  const rows = await fetchAllPaged<Record<string, unknown>>((a, b) =>
    admin.rpc("fuel_spend_lines", { p_from: from, p_to: to, p_vehicles: null, p_org: orgId }).range(a, b),
  );
  return rows.map((r) => {
    const date = String(r.tran_date).slice(0, 10);
    return {
      date,
      ...dataCalendarFields(date),
      truck: text(r.unit),
      driver: text(r.driver),
      brand: text(r.brand),
      state: text(r.state),
      city: text(r.city),
      store: text(r.site),
      tank: text(r.tank),
      gallons: num(r.gallons),
      cost: num(r.net_amount),
    };
  });
}
