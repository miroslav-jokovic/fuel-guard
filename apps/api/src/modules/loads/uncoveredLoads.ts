/**
 * Our own open loads with no truck, LISTED — what the dispatch board only counts (DISPATCH-WORKERS-PLAN E49,
 * DSW-S2a; the reader `source_own` stands on, RES-8 and D-DSW66).
 *
 * Which load is uncovered is not decided here: shared `loadBoardState` decides it ("uncovered" — open, and short a
 * driver or a truck), the rule the board's `uncoveredCount` and the Loads page's queue already count by, so the three
 * cannot disagree. Open means what `readTruckLoadPlans` means by it: not delivered or canceled, and not closed in
 * McLeod (`external_closed_at`).
 *
 * Each load carries what flow A's rules read (§1.8 M27 measured each on production, 2026-12-09): its listed stops in
 * order with McLeod's own coordinates and appointments (E46 — no geocoder, D-DSW99), weight, pieces, commodity,
 * hazmat, the customer, the broker's number, and when the mirror first saw it. `equipment` is passed as
 * the mirror holds it and is NOT the trailer the load needs: it is the type of the trailer already assigned (E49,
 * U65), so on a load with no trailer it is empty, and a reader of this list must not read it as a requirement.
 *
 * The load's PRICE is deliberately not here. The rates table is read only by the readers pinned in
 * `routes/loadRatesRoutes.test.ts`, each behind `dispatch.load_rates` (D-RATE7), and a worker with no caller has no
 * such check. Whether and how the dispatch workers read a price (RES-12, D-DSW57) is decided in the step that
 * needs it, not slipped in with this list.
 *
 * Org-scoped on every read (the service role bypasses RLS); stops in `IN_LIST_CHUNK` slices (`chunks`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunks, loadBoardState, type LoadStatus } from "@silvicom/shared";

/** 49 were open on 2026-12-09 (M27); a list that reaches this many is marked `truncated`, never silently cut. */
export const UNCOVERED_CAP = 500;
const STOP_CAP = 5000;
/** Only these statuses can be uncovered (`loadBoardState`); the filter keeps the read to open, unplanned work. */
const MAY_BE_UNCOVERED: readonly LoadStatus[] = ["pending_approval", "draft"];

export interface UncoveredStop {
  seq: number;
  kind: "pickup" | "dropoff";
  name: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  appointmentStart: string | null;
  appointmentEnd: string | null;
  lat: number | null;
  lon: number | null;
}

export interface UncoveredLoad {
  id: string;
  ref: string;
  status: LoadStatus;
  /** McLeod's own code (`A` for the measured 49), as the mirror holds it. */
  externalStatus: string | null;
  customerCode: string | null;
  customerName: string | null;
  brokerRef: string | null;
  commodity: string | null;
  weightLbs: number | null;
  pieces: number | null;
  hazmat: boolean;
  /** ⚠ The ASSIGNED trailer's type, not the one the load needs (E49): empty on a load with no trailer. */
  equipment: string | null;
  /** When the mirror first saw the load (M27's "in the mirror under a day"). */
  createdAt: string;
  stops: UncoveredStop[];
}

type LoadRow = {
  id: string; ref: string; status: string; source: string | null; external_status: string | null;
  driver_id: string | null; vehicle_id: string | null; customer_code: string | null; customer_name: string | null;
  broker_ref: string | null; commodity: string | null; weight_lbs: unknown; pieces: number | null; hazmat: boolean | null;
  equipment: string | null; created_at: string;
};
type StopRow = {
  load_id: string; seq: number; kind: string; name: string | null; location_name: string | null; city: string | null;
  state: string | null; postal_code: string | null; appointment_start: string | null; appointment_end: string | null;
  lat: unknown; lon: unknown;
};

const num = (v: unknown): number | null => (v == null || v === "" ? null : Number(v));

export async function listUncoveredLoads(
  admin: SupabaseClient,
  orgId: string,
): Promise<{ loads: UncoveredLoad[]; truncated: boolean }> {
  const { data, error } = await admin
    .from("loads")
    .select(
      "id, ref, status, source, external_status, driver_id, vehicle_id, customer_code, customer_name, broker_ref, " +
        "commodity, weight_lbs, pieces, hazmat, equipment, created_at",
    )
    .eq("org_id", orgId)
    .in("status", MAY_BE_UNCOVERED)
    .is("external_closed_at", null)
    .order("created_at", { ascending: true })
    .limit(UNCOVERED_CAP);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as LoadRow[];
  const uncovered = rows.filter(
    (l) => loadBoardState({ ...l, status: l.status as LoadStatus, source: l.source ?? "" }).queue === "uncovered",
  );

  const stops = new Map<string, UncoveredStop[]>();
  for (const ids of chunks(uncovered.map((l) => l.id))) {
    const { data: sData, error: sErr } = await admin
      .from("load_stops")
      .select("load_id, seq, kind, name, location_name, city, state, postal_code, appointment_start, appointment_end, lat, lon")
      .eq("org_id", orgId)
      // D-MK15 (T1 N-7): a stop McLeod stopped listing keeps its row — not a stop to plan on.
      .is("mcleod_removed_at", null)
      .in("load_id", ids)
      .order("seq", { ascending: true })
      .limit(STOP_CAP);
    if (sErr) throw new Error(sErr.message);
    for (const s of (sData ?? []) as unknown as StopRow[]) {
      const list = stops.get(s.load_id) ?? [];
      list.push({
        seq: s.seq,
        kind: s.kind === "pickup" ? "pickup" : "dropoff",
        name: s.location_name ?? s.name,
        city: s.city,
        state: s.state,
        postalCode: s.postal_code,
        appointmentStart: s.appointment_start,
        appointmentEnd: s.appointment_end,
        lat: num(s.lat),
        lon: num(s.lon),
      });
      stops.set(s.load_id, list);
    }
  }

  return {
    truncated: rows.length >= UNCOVERED_CAP,
    loads: uncovered.map((l) => ({
      id: l.id,
      ref: l.ref,
      status: l.status as LoadStatus,
      externalStatus: l.external_status,
      customerCode: l.customer_code,
      customerName: l.customer_name,
      brokerRef: l.broker_ref,
      commodity: l.commodity,
      weightLbs: num(l.weight_lbs),
      pieces: l.pieces,
      hazmat: l.hazmat === true,
      equipment: l.equipment,
      createdAt: l.created_at,
      stops: (stops.get(l.id) ?? []).sort((a, b) => a.seq - b.seq),
    })),
  };
}
