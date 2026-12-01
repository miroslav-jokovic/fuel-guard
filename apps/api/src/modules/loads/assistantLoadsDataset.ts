import type { SupabaseClient } from "@supabase/supabase-js";
import {
  boardStops,
  DATA_CALENDAR_FIELDS,
  dataCalendarFields,
  dayRangeInstants,
  loadBoardState,
  loadDeliveredAt,
  loadPickedUpAt,
  loadTypeOf,
  todayInZone,
  type ActivityStop,
  type DataDataset,
  type DataRow,
  type LoadStatus,
} from "@silvicom/shared";
import { listLoads } from "./dispatchLoads/queries.js";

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
 * ── WHAT IS DELIBERATELY NOT A FIELD ──────────────────────────────────────────────────────────────
 * · Rates and revenue. A load's rate sits behind the NAMED permission `dispatch.load_rates` (admin by
 *   default), not behind the Loads page; offering it here would hand it to every dispatcher who may open
 *   Loads. Revenue per truck is the Fleet report's (`finance_report`), behind `accounting`. A rate field
 *   needs a per-FIELD gate this engine does not have yet — named in AI-NATIVE-PLATFORM-PLAN Q-AIN12.
 * · Measured or billed miles: `miles` is McLeod's dispatched miles for the move (the load page's figure),
 *   as `loads_by_truck` says. Measured miles are `fuel_report`'s, billed miles `finance_report`'s.
 * · Notes, decline/cancel reasons and stop addresses: free text, no question needs them counted.
 *
 * ORG-SCOPED: `listLoads` filters `org_id` on every read it makes (loads, stops, drivers, dispatches).
 */
export const LOADS_DATASET: DataDataset = {
  key: "loads",
  description:
    "Every load DELIVERED in the period, one row each (the Loads page's Delivered tab, all dispatchers): delivery " +
    "day, truck, trailer, driver, dispatcher, customer, origin and destination city/state, McLeod's dispatched " +
    "miles, loaded or empty, reefer, hazmat. Use it for loads per customer, driver, dispatcher, lane or state. " +
    "Open (not yet delivered) loads are not in it. NO rates or revenue (Fleet report: finance_report). Miles are " +
    "dispatched miles, not measured (fuel_report) or billed (finance_report): say which.",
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
  },
};

/** The fields of a `listLoads` row this dataset reads. */
interface LoadRow {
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

export async function readLoadsDataset(
  admin: SupabaseClient,
  orgId: string,
  range: { from: string; to: string; timezone: string },
): Promise<DataRow[]> {
  const instants = dayRangeInstants(range.from, range.to, range.timezone);
  const rows = (await listLoads(admin, orgId, { from: instants.start, before: instants.endExclusive })) as LoadRow[];
  const out: DataRow[] = [];
  for (const l of rows) {
    if (loadBoardState(l).queue !== "delivered") continue;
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
    });
  }
  return out;
}
