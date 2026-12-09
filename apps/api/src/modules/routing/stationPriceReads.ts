import type { SupabaseClient } from "@supabase/supabase-js";
import { eachPage } from "../../lib/paging.js";

/**
 * The registry and tenant-price reads behind the Truck Stops listing (`routes/stations.ts`), paged at PostgREST's own
 * 1,000-row ceiling.
 *
 * WHY THIS FILE EXISTS. The route paged each read at 5,000 rows and stopped on the first page shorter
 * than that. PostgREST never returns more than 1,000 rows (`max_rows`), so the first page was ALWAYS
 * "short" and every read ended after 1,000 rows. That stayed invisible while the price table held one
 * day; once prices were KEPT (0245, 2026-08-24) each station brings up to 21 days of samples, and the
 * planning read is station-major, so the first 1,000 rows covered only the first few dozen stations.
 * Measured on production 2026-12-09: `fuel_prices_for_planning` returned 14,980 rows for 742 stations,
 * its first 1,000 held 53 of them, and every other station fell back to an estimate or to nothing —
 * while all 679 prices of that morning's Pilot report were stored. The owner reported it as "most of the
 * prices are not filled in" and read it, reasonably, as the new Pilot file's fault; the file parses whole.
 *
 * Paging through `eachPage` at its default 1,000 makes "short page" mean "last page" again. The route's
 * third read, the global posted layer, stays in the route: `fuel_prices_posted` belongs to posted-prices and
 * only the route is grandfathered to read it raw (`check-table-access.mjs`), so it pages the same way there.
 */

export interface PlanningPriceRow {
  station_id: string;
  net_price: number | string | null;
  posted_price: number | string | null;
  observed_at: string;
}

export interface StationMetaRow {
  id: string;
  brand: string;
  store_number: string | null;
  name: string | null;
  state: string | null;
  city: string | null;
  lat: number | string;
  lng: number | string;
  exit: string | null;
  coord_source: string | null;
}

/** Which read failed, so the route can say so; the PostgREST message is kept. */
export class StationReadError extends Error {
  constructor(readonly scope: string, message: string) {
    super(message);
  }
}

export async function paged(scope: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (e) {
    throw new StationReadError(scope, e instanceof Error ? e.message : String(e));
  }
}

/**
 * Every row `fuel_prices_for_planning` returns for the org's diesel: each station's latest price
 * however old, plus up to `cap` samples since `sinceIso`. Rows come station-major, newest first
 * (0245's `order by station_id, observed_at desc`), so the first row seen for a station is its latest —
 * and that order is stable, so it pages without skipping or repeating a row.
 */
export async function readPlanningPrices(
  admin: SupabaseClient,
  orgId: string,
  sinceIso: string,
  cap: number,
  onRows: (rows: PlanningPriceRow[]) => void,
): Promise<void> {
  await paged("fuel_prices read", () =>
    eachPage<PlanningPriceRow>(
      (from, to) =>
        admin
          .rpc("fuel_prices_for_planning", { p_org: orgId, p_since: sinceIso, p_cap: cap, p_product: "diesel" })
          .range(from, to) as unknown as PromiseLike<{ data: PlanningPriceRow[] | null; error: { message: string } | null }>,
      onRows,
    ),
  );
}

/** The active registry for the org's enabled networks (a global table: no org column). */
export async function readActiveStations(admin: SupabaseClient, brands: string[]): Promise<StationMetaRow[]> {
  const out: StationMetaRow[] = [];
  await paged("fuel_stations read", () =>
    eachPage<StationMetaRow>(
      (from, to) =>
        admin
          .from("fuel_stations")
          .select("id, brand, store_number, name, state, city, lat, lng, exit, coord_source")
          .eq("status", "active")
          .in("brand", brands)
          .order("id")
          .range(from, to),
      (rows) => out.push(...rows),
    ),
  );
  return out;
}
