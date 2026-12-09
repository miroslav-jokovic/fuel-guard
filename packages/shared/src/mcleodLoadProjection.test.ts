import { describe, expect, it } from "vitest";
import {
  projectLoadCharge,
  projectMcleodMovement,
  projectMcleodStatus,
  projectWeightLbs,
  type RawDispatchMovement,
  type RawDispatchStop,
} from "./mcleodLoadProjection.js";

const movement = (over: Partial<RawDispatchMovement> = {}): RawDispatchMovement => ({
  company_id: "TMS", movement_id: "900", order_id: "0135527", movement_status: "P", loaded: "L",
  dispatcher_user_id: "romann", driver_codes: ["DKELLY"], tractor_id: "702", trailer_id: "536686",
  trailer_type: "R", commodity: "paints", customer_id: "BATTSOL",
  customer_name: "BATTERY SOLUTIONS LLC", weight: "42000.0", weight_um: "LB",
  pieces: 24, consignee_refno: "PO-77", blnum: " 577366303 ", move_distance: "812.0", closed_at: null,
  // As the Board VM's current connector leaves them: never asked, so null (0638).
  total_charge: null, freight_charge: null, otherchargetotal: null, total_charge_c: null,
  bill_distance: null, bill_distance_um: null, order_loaded_movements: null, ...over,
});
// One order as McLeod states it (order 0132143, measured 2026-11-20): $3,620 over 836 billed miles, split
// over two loaded trips. PostgREST returns numeric columns as numbers; strings are accepted too.
const priced: Partial<RawDispatchMovement> = {
  total_charge: 3620, freight_charge: 3500, otherchargetotal: 120, total_charge_c: "USD",
  bill_distance: "836.0", bill_distance_um: "MI", order_loaded_movements: 2,
};
const stop = (over: Partial<RawDispatchStop> = {}): RawDispatchStop => ({
  stop_id: "s1", movement_sequence: 1, stop_type: "PU", status: "A", location_id: "BATTSOL1",
  location_name: "BATTERY SOLUTIONS", address: "1 Dock Rd", city_name: "Howell", state: "MI", zip_code: "48843",
  latitude: "42.600000", longitude: "-83.930000", sched_arrive_early: "2026-09-30T22:00:00+00:00",
  sched_arrive_late: null, actual_arrival: null, actual_departure: null, eta: null, contact_name: null,
  phone: null, ponum: null, ...over,
});
const ok = (m: RawDispatchMovement, s: RawDispatchStop[]) => {
  const r = projectMcleodMovement(m, s);
  if (!r.ok) throw new Error(r.reason);
  return r.load;
};

describe("McLeod status → our status (D-LMR7)", () => {
  it("A is uncovered, P dispatched, D delivered, V canceled", () => {
    expect(projectMcleodStatus("A", [])).toBe("pending_approval");
    expect(projectMcleodStatus("P", ["A", "A"])).toBe("approved");
    expect(projectMcleodStatus("D", [])).toBe("delivered");
    expect(projectMcleodStatus("V", [])).toBe("canceled");
  });
  it("P with a stop McLeod marks done is in transit", () => {
    expect(projectMcleodStatus("P", ["D", "A"])).toBe("in_transit");
  });
  it("an unknown McLeod status is refused, never defaulted", () => {
    expect(projectMcleodStatus("Q", [])).toBeNull();
    expect(projectMcleodStatus(null, [])).toBeNull();
    const r = projectMcleodMovement(movement({ movement_status: "Q" }), []);
    expect(r).toEqual({ ok: false, movement_id: "900", reason: "unknown McLeod status 'Q'" });
  });
});

describe("weight (D-LMR8)", () => {
  it("a McLeod 0 is 'not entered' and projects to null", () => {
    expect(projectWeightLbs(0, "LB")).toBeNull();
    expect(projectWeightLbs("0.0", "LB")).toBeNull();
  });
  it("a real pound weight passes through as a number, whatever form PostgREST returns it in", () => {
    expect(projectWeightLbs("42000.0", "LB")).toBe(42000);
    expect(projectWeightLbs(42000, "LB ")).toBe(42000);
  });
  it("a weight in any other unit is not written as pounds", () => {
    expect(projectWeightLbs(19000, "KG")).toBeNull();
    expect(projectWeightLbs(19000, null)).toBeNull();
  });
  it("0 pieces is 'not entered' too", () => {
    expect(ok(movement({ pieces: 0 }), []).pieces).toBeNull();
    expect(ok(movement(), []).pieces).toBe(24);
  });
});

describe("the load", () => {
  it("keys on company:movement, the same external_id the load feed always used", () => {
    expect(ok(movement(), []).external_id).toBe("TMS:900");
  });
  it("carries McLeod's words beside ours: status letter, customer, consignee, L as loaded", () => {
    const l = ok(movement(), []);
    expect(l).toMatchObject({ external_status: "P", customer_code: "BATTSOL", consignee_ref: "PO-77", broker_ref: "577366303", loaded: true, equipment: "Reefer" });
    expect(ok(movement({ loaded: "E" }), []).loaded).toBe(false);
    expect(ok(movement({ loaded: null }), []).loaded).toBeNull();
  });
  it("carries the customer's name beside its code (Q-LMR5), and a name McLeod did not give stays null", () => {
    expect(ok(movement(), [])).toMatchObject({ customer_code: "BATTSOL", customer_name: "BATTERY SOLUTIONS LLC" });
    expect(ok(movement({ customer_name: null }), []).customer_name).toBeNull();
  });
  it("a movement with no order is not a load we can show — refused with the reason", () => {
    expect(projectMcleodMovement(movement({ order_id: null }), [])).toMatchObject({ ok: false, reason: "no order attached" });
  });
  // A stop's number is its identity in `load_stops` (unique on load + seq). Falling back to position
  // could collide with another stop's real number and fail a whole batch (audit 2026-09-28).
  it.each([
    ["missing", [stop({ stop_id: "a", movement_sequence: 1 }), stop({ stop_id: "b", movement_sequence: null, stop_type: "SO" })]],
    ["repeated", [stop({ stop_id: "a", movement_sequence: 2 }), stop({ stop_id: "b", movement_sequence: 2, stop_type: "SO" })]],
  ])("a movement whose stop sequence is %s is refused by name, never numbered by position", (_label, stops) => {
    expect(projectMcleodMovement(movement(), stops)).toEqual({ ok: false, movement_id: "900", reason: "stop sequence missing or repeated" });
  });
  it("keeps both seats of a team, the first as the driver and the second as the co-driver (D-LA2)", () => {
    const r = projectMcleodMovement(movement({ driver_codes: ["DKELLY", "JSMITH"] }), []);
    expect(r.ok && [r.load.driver_code, r.load.co_driver_code]).toEqual(["DKELLY", "JSMITH"]);
    expect(r.ok && r.notes).toEqual([]);
  });

  it("leaves the co-driver empty on a solo run and on a movement with no driver yet", () => {
    expect(ok(movement(), []).co_driver_code).toBeNull();
    expect(ok(movement({ driver_codes: [] }), [])).toMatchObject({ driver_code: null, co_driver_code: null });
  });

  it("says so when McLeod names a third driver, which has no column to land in", () => {
    const r = projectMcleodMovement(movement({ driver_codes: ["DKELLY", "JSMITH", "ALEE"] }), []);
    expect(r.ok && r.load.co_driver_code).toBe("JSMITH");
    expect(r.ok && r.notes.join()).toMatch(/3 drivers DKELLY, JSMITH, ALEE — first two kept/);
  });
});

describe("stops", () => {
  it("draws PU and SO in McLeod's order, keeping McLeod's sequence numbers; VA/SP stay in raw with a note", () => {
    const r = projectMcleodMovement(movement(), [
      stop({ stop_id: "c", movement_sequence: 3, stop_type: "SO" }),
      stop({ stop_id: "b", movement_sequence: 2, stop_type: "VA" }),
      stop(),
    ]);
    expect(r.ok && r.load.stops.map((s) => [s.seq, s.kind])).toEqual([[1, "pickup"], [3, "dropoff"]]);
    expect(r.ok && r.notes.join()).toMatch(/type 'VA' kept in raw/);
  });
  it("uses McLeod's real stop name, and falls back to city/state only when it has none", () => {
    expect(ok(movement(), [stop()]).stops[0]!.name).toBe("BATTERY SOLUTIONS");
    expect(ok(movement(), [stop({ location_name: null })]).stops[0]!.name).toBe("Howell, MI");
  });
  it("maps McLeod's actuals, ETA and contact to their own columns — never into the driver's arrived_at", () => {
    const s = ok(movement(), [stop({ actual_arrival: "2026-09-30T21:52:00+00:00", eta: "2026-09-30T21:45:00+00:00", phone: "5555550100", ponum: "PO-9" })]).stops[0]!;
    expect(s).toMatchObject({ actual_arrival_at: "2026-09-30T21:52:00+00:00", eta_at: "2026-09-30T21:45:00+00:00", contact_phone: "5555550100", po_number: "PO-9" });
    expect(Object.keys(s)).not.toContain("arrived_at");
  });
  it("coordinates arrive as numbers", () => {
    const s = ok(movement(), [stop()]).stops[0]!;
    expect([s.lat, s.lon]).toEqual([42.6, -83.93]);
  });
  it("every projected stop carries McLeod's stop id, trimmed", () => {
    // McLeod pads char columns; 0660's unique index and the RPC both key on the trimmed id.
    const stops = ok(movement(), [
      stop({ stop_id: "  4410921 ", movement_sequence: 1 }),
      stop({ stop_id: "4410922  ", movement_sequence: 2, stop_type: "SO" }),
    ]).stops;
    expect(stops.map((s) => s.mcleod_stop_id)).toEqual(["4410921", "4410922"]);
  });
});

describe("what a load pays (LOAD-RATES-PLAN D-RATE3..5)", () => {
  it("a loaded load carries McLeod's figures verbatim: total, linehaul, other, currency, billed miles, legs", () => {
    expect(ok(movement(priced), [stop()]).charge).toEqual({
      total_charge: 3620, linehaul: 3500, other_charges: 120, currency: "USD", billed_miles: 836, order_loaded_movements: 2,
    });
  });
  it("a connector that never read charges leaves the load unpriced, never priced at 0", () => {
    expect(ok(movement(), [stop()]).charge).toBeNull();
  });
  it("an EMPTY movement is never priced — it repeats its order's charge, which would count the freight twice", () => {
    expect(ok(movement({ ...priced, loaded: "E" }), [stop()]).charge).toBeNull();
  });
  it("a movement whose loaded flag McLeod did not state is not priced either", () => {
    expect(ok(movement({ ...priced, loaded: null }), [stop()]).charge).toBeNull();
  });
  it("a VOIDED load is never priced — its order was voided too (622 of 622 measured)", () => {
    expect(ok(movement({ ...priced, movement_status: "V" }), [stop()]).charge).toBeNull();
  });
  it.each(["A", "D"])("an uncovered or delivered loaded load (McLeod %s) is priced", (status) => {
    expect(ok(movement({ ...priced, movement_status: status }), [stop()]).charge?.total_charge).toBe(3620);
  });
  it("a dispatched load in transit is priced", () => {
    expect(ok(movement(priced), [stop({ status: "D" })]).status).toBe("in_transit");
    expect(ok(movement(priced), [stop({ status: "D" })]).charge?.total_charge).toBe(3620);
  });
  it("no total from McLeod, no price — even when its parts are stated", () => {
    expect(ok(movement({ ...priced, total_charge: null }), [stop()]).charge).toBeNull();
  });
  it("a $0 total McLeod stated is kept as $0 (10 orders measured), not read as missing", () => {
    expect(ok(movement({ ...priced, total_charge: 0 }), [stop()]).charge?.total_charge).toBe(0);
  });
  it("a negative other charge is kept as McLeod recorded it (as low as −$1,000 measured)", () => {
    const c = ok(movement({ ...priced, total_charge: 2000, freight_charge: 3000, otherchargetotal: -1000 }), [stop()]).charge!;
    expect([c.total_charge, c.linehaul, c.other_charges]).toEqual([2000, 3000, -1000]);
  });
  it("blank parts stay blank; a blank or space-padded currency is trimmed, an empty one is null", () => {
    const c = ok(movement({ ...priced, freight_charge: null, otherchargetotal: null, total_charge_c: "   " }), [stop()]).charge!;
    expect([c.linehaul, c.other_charges, c.currency]).toEqual([null, null, null]);
    expect(ok(movement({ ...priced, total_charge_c: "USD " }), [stop()]).charge!.currency).toBe("USD");
  });
  it("billed miles only when McLeod's unit is miles — a number in another unit is never read as miles", () => {
    expect(ok(movement({ ...priced, bill_distance_um: "KM" }), [stop()]).charge!.billed_miles).toBeNull();
    expect(ok(movement({ ...priced, bill_distance_um: null }), [stop()]).charge!.billed_miles).toBeNull();
    expect(ok(movement({ ...priced, bill_distance_um: "mi " }), [stop()]).charge!.billed_miles).toBe(836);
  });
  it("money is never rounded, signed or divided here", () => {
    expect(projectLoadCharge(movement({ ...priced, total_charge: "4580.39" }), "approved")!.total_charge).toBe(4580.39);
  });
});
