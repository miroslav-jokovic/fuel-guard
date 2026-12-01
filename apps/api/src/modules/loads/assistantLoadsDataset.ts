import type { SupabaseClient } from "@supabase/supabase-js";
import {
  boardStops,
  DATA_CALENDAR_FIELDS,
  dataCalendarFields,
  dayRangeInstants,
  LOAD_RATES_PERMISSION,
  loadBoardState,
  loadRatePerMile,
  loadDeliveredAt,
  loadPickedUpAt,
  loadTypeOf,
  todayInZone,
  type ActivityStop,
  type DataDataset,
  type DataRow,
  type LoadCharges,
  type LoadStatus,
} from "@silvicom/shared";
import { listLoads } from "./dispatchLoads/queries.js";
import { readLoadCharges } from "./loadCharges.js";

/**
 * `query_data`'s `loads` dataset (D-AIN13, 2026-12-01): one row per load DELIVERED in the period — the
 * Loads page's Delivered tab, every dispatcher's loads — so Ask 360 can answer the question shapes no
 * single tool does: loads per customer, per driver, per dispatcher, per lane, empty moves per truck,
 * deliveries into a state, average dispatched miles per load by customer.
 *
 * ── WHY `listLoads` AND NOTHING ELSE ─────────────────────────────────────────────────────────────
 * The same read with the same instants as the page and `loads_by_truck`: `dayRangeInstants` of the
 * carrier's days, a load kept only when its LAST delivery left inside them (D-LA6), then the rows
 * `loadBoardState` puts in the `delivered` queue. So "Acme had 14 loads in October" is what the Delivered
 * tab lists for October with that customer's rows counted. It never reads `loads` itself.
 *
 * ── RATES: A FIELD WITH ITS OWN PERMISSION (Q-AIN12 (b), owner 2026-12-01) ─────────────────────────
 * What a load pays sits behind the NAMED permission `dispatch.load_rates` (admin by default, LOAD-RATES-PLAN
 * D-RATE6), not behind the Loads page, and the server withholds it rather than the screen hiding it
 * (D-RATE7). So the rate fields carry `requires: dispatch.load_rates`: for a caller without it they are not
 * in their catalogue (`datasetForCaller`) and `load_charges` is not read at all — the read below fetches
 * prices only when the catalogue it is handed has `rate`. The figures are `readLoadCharges`' (the one
 * reader behind every screen that prints a price) and rate per mile is `loadRatePerMile` (the order total
 * over BILLED miles, never the route's). McLeod states one total per ORDER and never divides it (D-RATE4),
 * so a split order's every leg carries the whole total: `split_trips` says so, and the field words tell the
 * model that summing it counts such an order once per leg. These are the ORDER's figures, not booked
 * revenue — that is the Fleet report's (`finance_report`), after McLeod's GL close.
 *
 * ── WHAT IS DELIBERATELY NOT A FIELD ──────────────────────────────────────────────────────────────
 * · Measured or billed-on-the-GL miles: `miles` is McLeod's dispatched miles for the move (the load page's
 *   figure), as `loads_by_truck` says. Measured miles are `fuel_report`'s.
 * · Notes, decline/cancel reasons and stop addresses: free text, no question needs them counted.
 *
 * ORG-SCOPED: `listLoads` filters `org_id` on every read it makes (loads, stops, drivers, dispatches).
 */
export const LOADS_DATASET: DataDataset = {
  key: "loads",
  description:
    "Every load DELIVERED in the period, one row each (the Loads page's Delivered tab, all dispatchers): delivery " +
    "day, truck, trailer, driver, dispatcher, customer, origin and destination city/state, McLeod's dispatched " +
    "miles, loaded or empty, reefer, hazmat, and — only when the rate fields are listed below — what the order pays. " +
    "Use it for loads per customer, driver, dispatcher, lane or state, and rates by customer or lane. Open (not yet " +
    "delivered) loads are not in it. With no rate field listed, this person may not see load rates: say so. Rates " +
    "are McLeod's order figures, not booked revenue (Fleet report: finance_report). Miles are dispatched miles, " +
    "not measured (fuel_report): say which.",
  fields: {
    date: { type: "date", description: "Delivery day on the carrier's clock (when the truck left the last delivery stop), YYYY-MM-DD." },
    ...DATA_CALENDAR_FIELDS,
    pickup_date: { type: "date", description: "Day the truck left the first pickup, YYYY-MM-DD; empty when not recorded." },
    load: { type: "text", description: "The load's reference (McLeod order number)." },
    truck: { type: "text", description: "Truck unit number; empty when no truck was assigned." },
    trailer: { type: "text", description: "Trailer unit number; empty when none." },
    driver: { type: "text", description: "Driver's full name; empty when none." },
    co_driver: { type: "text", description: "Team load's second driver; empty on a solo load." },
    dispatcher: { type: "text", description: "Dispatcher as the dispatch screens name them (fleet in capitals, else login)." },
    customer: { type: "text", description: "McLeod customer (shipper/broker) name; empty on a manual load." },
    commodity: { type: "text", description: "Commodity as entered on the load." },
    type: { type: "text", description: "Regular or Reefer (trailer type)." },
    hazmat: { type: "text", description: "yes or no." },
    loaded: { type: "text", description: "loaded, or empty for an empty move (still a delivered row: filter loaded = loaded to count paid loads)." },
    miles: { type: "number", description: "McLeod's dispatched miles for the move; empty when McLeod gave none (never a zero)." },
    stops: { type: "number", description: "How many stops the load has (pickups + deliveries)." },
    origin_city: { type: "text", description: "City of the first pickup." },
    origin_state: { type: "text", description: "Two-letter state of the first pickup." },
    destination_city: { type: "text", description: "City of the last delivery." },
    destination_state: { type: "text", description: "Two-letter state of the last delivery." },
    rate: {
      type: "number",
      requires: LOAD_RATES_PERMISSION,
      description:
        "Dollars the customer pays for the whole McLeod ORDER (its total charge); empty when McLeod states none (an " +
        "empty move). A split order (split_trips above 1) carries its whole total on every leg, so a sum counts it " +
        "once per leg: for totals filter split_trips lte 1, or say the sum includes split orders.",
    },
    linehaul: { type: "number", requires: LOAD_RATES_PERMISSION, description: "The order's linehaul (freight) charge, dollars." },
    billed_miles: { type: "number", requires: LOAD_RATES_PERMISSION, description: "Miles McLeod billed the order on; empty when it billed otherwise." },
    rate_per_mile: {
      type: "number",
      requires: LOAD_RATES_PERMISSION,
      description: "rate ÷ billed_miles, dollars per mile; empty without billed miles. Average it per group, never sum it.",
    },
    split_trips: { type: "number", requires: LOAD_RATES_PERMISSION, description: "How many loaded trips carry this order; above 1 the order is split." },
  },
};

/** The fields of a `listLoads` row this dataset reads. */
interface LoadRow {
  id: string;
  status: LoadStatus;
  source: string;
  external_status?: string | null;
  ref?: string | null;
  equipment?: string | null;
  commodity?: string | null;
  hazmat?: boolean | null;
  loaded?: boolean | null;
  total_miles?: number | string | null;
  customer_name?: string | null;
  driver_name?: string | null;
  co_driver_name?: string | null;
  dispatcher_name?: string | null;
  vehicle_unit?: string | null;
  trailer_unit?: string | null;
  stops?: Array<ActivityStop & { city?: string | null; state?: string | null }>;
}

const text = (v: unknown): string | null => (v == null || String(v).trim() === "" ? null : String(v).trim());
const miles = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const dayOf = (at: string | null, zone: string): string | null => (at ? todayInZone(new Date(at), zone) : null);

/** A load's price fields from its `load_charges` row; all empty when McLeod states no price (D-RATE3). */
function priceOf(c: LoadCharges | undefined): DataRow {
  if (!c) return { rate: null, linehaul: null, billed_miles: null, rate_per_mile: null, split_trips: null };
  const perMile = loadRatePerMile(c);
  return {
    rate: c.total_charge,
    linehaul: c.linehaul,
    billed_miles: c.billed_miles,
    rate_per_mile: perMile == null ? null : Math.round(perMile * 100) / 100,
    split_trips: c.order_loaded_movements,
  };
}

export async function readLoadsDataset(
  admin: SupabaseClient,
  orgId: string,
  range: { from: string; to: string; timezone: string },
  /** The caller's catalogue (`datasetForCaller`): prices are read only when it holds `rate` (D-RATE7). */
  dataset: DataDataset = LOADS_DATASET,
): Promise<DataRow[]> {
  const instants = dayRangeInstants(range.from, range.to, range.timezone);
  const rows = (await listLoads(admin, orgId, { from: instants.start, before: instants.endExclusive })) as LoadRow[];
  const delivered = rows.filter((l) => loadBoardState(l).queue === "delivered");
  const charges = "rate" in dataset.fields ? await readLoadCharges(admin, orgId, delivered.map((l) => l.id)) : null;
  const out: DataRow[] = [];
  for (const l of delivered) {
    const stops = l.stops ?? [];
    const date = dayOf(loadDeliveredAt(stops), range.timezone);
    // `listLoads` keeps a delivered row only when its last delivery left inside the window, so a row
    // without one cannot be here; skipped rather than dated by a guess if that ever changes.
    if (!date) continue;
    const { pickup, delivery } = boardStops(stops);
    const kind = loadTypeOf(l);
    out.push({
      date,
      ...dataCalendarFields(date),
      pickup_date: dayOf(loadPickedUpAt(stops), range.timezone),
      load: text(l.ref),
      truck: text(l.vehicle_unit),
      trailer: text(l.trailer_unit),
      driver: text(l.driver_name),
      co_driver: text(l.co_driver_name),
      dispatcher: text(l.dispatcher_name),
      customer: text(l.customer_name),
      commodity: text(l.commodity),
      type: kind.base,
      hazmat: kind.hazmat ? "yes" : "no",
      loaded: l.loaded === false ? "empty" : "loaded",
      miles: miles(l.total_miles),
      stops: stops.length,
      origin_city: text(pickup?.city),
      origin_state: text(pickup?.state),
      destination_city: text(delivery?.city),
      destination_state: text(delivery?.state),
      ...(charges ? priceOf(charges.get(l.id)) : {}),
    });
  }
  return out;
}
