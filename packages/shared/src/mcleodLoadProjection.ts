import type { LoadStatus } from "./loadsContract.js";

/**
 * McLeod's raw dispatch rows → the product's load (LOADS-MIRROR-PLAN.md LR4; D-LMR2, D-LMR4, D-LMR7,
 * D-LMR8). Pure: no clock, no I/O. The API reads `mcleod_dispatch_*` and writes `loads` /
 * `load_stops`; every rule about what McLeod's words MEAN lives here, where a unit test can pin it and
 * where "re-run the projection" is the whole cost of changing one.
 *
 * Inputs are the raw tables' own column names (0364, 0367) — never a second vocabulary.
 */

export interface RawDispatchMovement {
  company_id: string;
  movement_id: string;
  order_id: string | null;
  movement_status: string | null;
  loaded: string | null;
  dispatcher_user_id: string | null;
  driver_codes: string[];
  tractor_id: string | null;
  trailer_id: string | null;
  trailer_type: string | null;
  commodity: string | null;
  customer_id: string | null;
  customer_name: string | null;
  weight: number | string | null;
  weight_um: string | null;
  pieces: number | null;
  consignee_refno: string | null;
  /** McLeod `orders.blnum` — at Silvicom the BROKER'S load number, not the bill of lading's (0749). */
  blnum: string | null;
  move_distance: number | string | null;
  closed_at: string | null;
  // The order's charges (0638, LOAD-RATES-PLAN D-RATE1). Null until the Board VM's connector reads them.
  total_charge: number | string | null;
  freight_charge: number | string | null;
  otherchargetotal: number | string | null;
  total_charge_c: string | null;
  bill_distance: number | string | null;
  bill_distance_um: string | null;
  order_loaded_movements: number | null;
}

export interface RawDispatchStop {
  stop_id: string;
  movement_sequence: number | null;
  stop_type: string | null;
  status: string | null;
  location_id: string | null;
  location_name: string | null;
  address: string | null;
  city_name: string | null;
  state: string | null;
  zip_code: string | null;
  latitude: number | string | null;
  longitude: number | string | null;
  sched_arrive_early: string | null;
  sched_arrive_late: string | null;
  actual_arrival: string | null;
  actual_departure: string | null;
  eta: string | null;
  contact_name: string | null;
  phone: string | null;
  ponum: string | null;
}

export interface ProjectedStop {
  /**
   * McLeod's `stop.id`, trimmed — the stop's identity on our side from S0b on (T1 N-7, D-MK15):
   * `apply_mcleod_load_stops` (0660) upserts on `(load_id, mcleod_stop_id)`, so `load_stops.id` survives
   * every re-send and a driver's queued tap still names a row that exists. `seq` is only its position.
   */
  mcleod_stop_id: string;
  seq: number;
  kind: "pickup" | "dropoff";
  name: string;
  address_line: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  lat: number | null;
  lon: number | null;
  appointment_start: string | null;
  appointment_end: string | null;
  location_name: string | null;
  location_code: string | null;
  external_status: string | null;
  actual_arrival_at: string | null;
  actual_departure_at: string | null;
  eta_at: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  po_number: string | null;
}

export interface ProjectedLoad {
  external_id: string;
  ref: string;
  status: LoadStatus;
  external_status: string | null;
  equipment: string | null;
  commodity: string | null;
  total_miles: number | null;
  /** McLeod's driver code, resolved to a Silvicom driver by the API (first of a team). */
  driver_code: string | null;
  /**
   * The team's second driver code (LOADS-ACTIVITY-PLAN D-LA2), null on a solo run. McLeod's measured
   * maximum is two (28 team movements of 942, 2026-10-19); a third is reported in `notes`, never kept.
   */
  co_driver_code: string | null;
  vehicle_unit: string | null;
  trailer_unit: string | null;
  dispatcher_external_id: string | null;
  customer_code: string | null;
  customer_name: string | null;
  weight_lbs: number | null;
  pieces: number | null;
  consignee_ref: string | null;
  /** The broker's own load number (`orders.blnum`, 0749): what broker mail is matched by (D-BMW3). Never `bol_number`. */
  broker_ref: string | null;
  loaded: boolean | null;
  external_closed_at: string | null;
  stops: ProjectedStop[];
  /** What the load pays (`load_charges`, 0639), or null when it has no price to show (`projectLoadCharge`). */
  charge: ProjectedCharge | null;
}

/** One `load_charges` row's figures — McLeod's, verbatim (LOAD-RATES-PLAN D-RATE2). */
export interface ProjectedCharge {
  total_charge: number;
  linehaul: number | null;
  other_charges: number | null;
  currency: string | null;
  /** The ORDER's billed miles, only when McLeod's unit is miles (D-RATE5). */
  billed_miles: number | null;
  /** > 1: the order is split over that many loaded trips, each showing the order's whole total (D-RATE4). */
  order_loaded_movements: number | null;
}

/**
 * Whether a McLeod load has a price to show, and what it is (LOAD-RATES-PLAN D-RATE3..5).
 *
 *  · LOADED movements only. The price is the ORDER's, and an order's empty movements carry the same
 *    figure: 3,631 of 4,403 orders in the 90 days to 2026-10-09 had one loaded and one empty movement, so
 *    pricing the empty one would count the same freight twice. A movement whose `loaded` is not stated
 *    gets no price either: not knowing is not "loaded".
 *  · NOT a voided load. All 622 voided loaded movements on orders since 2026-01-01 belong to orders
 *    McLeod voided too (`orders.status = 'V'` on 622 / 622), so the price was never earned.
 *  · Only when McLeod states a total. Its parts may be blank and are kept as blank.
 *  · Billed miles only when McLeod's unit is miles (`MI` on every one of 13,478 rows measured): a number in
 *    another unit must never be read as miles.
 *
 * Nothing is rounded, signed or divided here: the figures are McLeod's, and McLeod records negative other
 * charges (10 orders since 2026-01-01). Rate per mile is worked out where it is shown, never stored.
 */
export function projectLoadCharge(m: RawDispatchMovement, status: LoadStatus): ProjectedCharge | null {
  if (status === "canceled") return null;
  if (m.loaded !== "L") return null;
  const total = num(m.total_charge);
  if (total == null) return null;
  const currency = (m.total_charge_c ?? "").trim();
  return {
    total_charge: total,
    linehaul: num(m.freight_charge),
    other_charges: num(m.otherchargetotal),
    currency: currency || null,
    billed_miles: (m.bill_distance_um ?? "").trim().toUpperCase() === "MI" ? num(m.bill_distance) : null,
    order_loaded_movements: m.order_loaded_movements ?? null,
  };
}

export type ProjectionOutcome =
  | { ok: true; load: ProjectedLoad; notes: string[] }
  | { ok: false; movement_id: string; reason: string };

/**
 * Whether McLeod has the truck gone from a stop. `stop.status` takes two values on the open board, `A`
 * and `D`. Measured on live `lme` 2026-09-28 (96 `P` movements, 253 stops): all 97 `D` stops carry
 * `actual_departure` and none of the 156 `A` stops does. Five `A` stops carry an arrival: the truck is
 * AT that stop, which is not behind it. No movement had a `D` stop after a stop that was not `D`.
 * So `D` is "departed", and it is the one definition read by both the projection (in transit = a stop
 * departed) and the live map (next stop = the first not departed, `nextStopOnRoute`).
 */
export function mcleodStopDeparted(stopStatus: string | null | undefined): boolean {
  return (stopStatus ?? "").trim() === "D";
}

/**
 * McLeod movement status → our status (D-LMR7: status is McLeod's, the Dispatch act is separate).
 *
 *   A (available, not covered)          → pending_approval — the page says "Uncovered"
 *   P (planned/dispatched), none done   → approved         — "Dispatched in McLeod"
 *   P, a stop McLeod marks done ('D')   → in_transit
 *   D (delivered)                       → delivered
 *   V (void)                            → canceled
 *
 * Alex confirmed the four letters on 2026-09-24. Anything else is refused rather than guessed: a new
 * McLeod status should reach a person, not a default.
 */
export function projectMcleodStatus(movementStatus: string | null, stopStatuses: (string | null)[]): LoadStatus | null {
  switch ((movementStatus ?? "").trim()) {
    case "A":
      return "pending_approval";
    case "P":
      return stopStatuses.some(mcleodStopDeparted) ? "in_transit" : "approved";
    case "D":
      return "delivered";
    case "V":
      return "canceled";
    default:
      return null;
  }
}

/**
 * D-LMR8: McLeod's 0 is "no weight entered", not a weightless load. Measured on every 2026 TMS order
 * (12,581): a 0 appears ONLY on delivered orders (8,526), never on A, P or V, and every delivered order
 * older than ~2 weeks is either weighed or 0 — McLeod writes the 0 after delivery. So 0 → null. A unit
 * other than LB (none exist) → null too, until someone rules on a conversion: `weight_lbs` must never
 * hold a number in another unit.
 */
export function projectWeightLbs(weight: number | string | null, unit: string | null): number | null {
  if (weight == null) return null;
  const n = Number(weight);
  if (!Number.isFinite(n) || n <= 0) return null;
  return (unit ?? "").trim().toUpperCase() === "LB" ? n : null;
}

/** McLeod stop types core can draw (D-LM15). VA/VP are interline points, SD/SP split-trailer stops (Alex, 2026-09-24). */
const STOP_KIND: Record<string, "pickup" | "dropoff"> = { PU: "pickup", SO: "dropoff" };

/** Trailer type is where reefer lives at this carrier (D-LM13). */
const EQUIPMENT_LABEL: Record<string, string> = { V: "Van", R: "Reefer" };

const num = (v: number | string | null): number | null => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function stopName(s: RawDispatchStop): string {
  if (s.location_name) return s.location_name;
  if (s.city_name && s.state) return `${s.city_name}, ${s.state}`;
  return s.city_name ?? s.state ?? s.location_id ?? "Stop";
}

export function projectMcleodMovement(m: RawDispatchMovement, stops: RawDispatchStop[]): ProjectionOutcome {
  const status = projectMcleodStatus(m.movement_status, stops.map((s) => s.status));
  if (!m.order_id) return { ok: false, movement_id: m.movement_id, reason: "no order attached" };
  // A stop's number is its identity on our side (`load_stops` is unique on load + seq), so a movement
  // whose stops lack McLeod's sequence, or repeat one, cannot be stored. Refused HERE, one movement at a
  // time: it used to fall back to the stop's position, which can collide with another stop's real number
  // and fail the whole batch's stop write, every cycle. Never seen — 0 null, 0 repeated in 72,633 TMS
  // stops over the year to 2026-09-28 — which is why it must be said by name if it ever happens.
  const numbered = stops.flatMap((s) => (s.movement_sequence == null ? [] : [{ ...s, movement_sequence: s.movement_sequence }]));
  // One test covers both: a missing number leaves fewer distinct numbers than stops, and so does a repeat.
  if (new Set(numbered.map((s) => s.movement_sequence)).size !== stops.length) {
    return { ok: false, movement_id: m.movement_id, reason: "stop sequence missing or repeated" };
  }
  if (!status) return { ok: false, movement_id: m.movement_id, reason: `unknown McLeod status '${m.movement_status ?? ""}'` };

  const notes: string[] = [];
  const ordered = [...numbered].sort((a, b) => a.movement_sequence - b.movement_sequence);
  const projected: ProjectedStop[] = [];
  ordered.forEach((s) => {
    const kind = STOP_KIND[(s.stop_type ?? "").trim()];
    if (!kind) {
      notes.push(`movement ${m.movement_id}: stop ${s.movement_sequence} type '${s.stop_type ?? ""}' kept in raw, not drawn`);
      return;
    }
    projected.push({
      mcleod_stop_id: s.stop_id.trim(),
      // McLeod's own sequence, so a stop keeps its number across syncs even when a VA sits between.
      seq: s.movement_sequence,
      kind,
      name: stopName(s),
      address_line: s.address,
      city: s.city_name,
      state: s.state,
      postal_code: s.zip_code,
      lat: num(s.latitude),
      lon: num(s.longitude),
      appointment_start: s.sched_arrive_early,
      appointment_end: s.sched_arrive_late,
      location_name: s.location_name,
      location_code: s.location_id,
      external_status: s.status,
      actual_arrival_at: s.actual_arrival,
      actual_departure_at: s.actual_departure,
      eta_at: s.eta,
      contact_name: s.contact_name,
      contact_phone: s.phone,
      po_number: s.ponum,
    });
  });
  // Both seats of a team are kept (D-LA2). Before 0493 only the first was, and every second driver read
  // as having hauled nothing since the mirror began. A third has nowhere to go, so it is said, not dropped.
  if (m.driver_codes.length > 2) notes.push(`movement ${m.movement_id}: ${m.driver_codes.length} drivers ${m.driver_codes.join(", ")} — first two kept`);

  const trailerType = (m.trailer_type ?? "").trim();
  return {
    ok: true,
    notes,
    load: {
      external_id: `${m.company_id}:${m.movement_id}`,
      ref: m.order_id,
      status,
      external_status: m.movement_status,
      equipment: trailerType ? (EQUIPMENT_LABEL[trailerType] ?? trailerType) : null,
      commodity: m.commodity,
      total_miles: num(m.move_distance),
      driver_code: m.driver_codes[0] ?? null,
      co_driver_code: m.driver_codes[1] ?? null,
      vehicle_unit: m.tractor_id,
      trailer_unit: m.trailer_id,
      dispatcher_external_id: m.dispatcher_user_id,
      customer_code: m.customer_id,
      customer_name: m.customer_name,
      weight_lbs: projectWeightLbs(m.weight, m.weight_um),
      // Same reading as weight (D-LMR8): McLeod's 0 pieces is "not entered" — the one zero-weight order
      // on the 2026-09-24 board carried 0 pieces too, and zero-weight orders carry pieces on 2 of 8,526.
      pieces: m.pieces != null && m.pieces > 0 ? m.pieces : null,
      consignee_ref: m.consignee_refno,
      broker_ref: m.blnum?.trim() || null,
      loaded: m.loaded === "L" ? true : m.loaded === "E" ? false : null,
      external_closed_at: m.closed_at,
      stops: projected,
      charge: projectLoadCharge(m, status),
    },
  };
}
