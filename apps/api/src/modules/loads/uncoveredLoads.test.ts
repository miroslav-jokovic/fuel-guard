import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { listUncoveredLoads, UNCOVERED_CAP } from "./uncoveredLoads.js";

/**
 * The list behind `source_own` (DISPATCH-WORKERS-PLAN E49, DSW-S2a): our open loads with no truck, by the board's own
 * "uncovered" rule, with the stops, figures and charge flow A reads.
 */
const ORG = "11111111-1111-4111-8111-111111111111";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const load = (id: string, over: Record<string, unknown> = {}) => ({
  id, ref: `R-${id.slice(0, 4)}`, status: "pending_approval", source: "tms", external_status: "A", driver_id: null,
  vehicle_id: null, customer_code: "CUST1", customer_name: "Planted Customer", broker_ref: "BR-1", commodity: "PAPER",
  weight_lbs: "42000", pieces: 22, hazmat: false, equipment: null, created_at: "2026-12-09T15:00:00Z", ...over,
});
const stop = (loadId: string, seq: number, over: Record<string, unknown> = {}) => ({
  load_id: loadId, seq, kind: seq === 1 ? "pickup" : "dropoff", name: `Stop ${seq}`, location_name: null, city: "Howell",
  state: "MI", postal_code: "48843", appointment_start: "2026-12-11T14:00:00Z", appointment_end: null, lat: "42.6", lon: "-83.9",
  mcleod_removed_at: null, ...over,
});

/** Serve rows as Postgres would for the filters the read actually applied. */
const orgOnly = (rows: Record<string, unknown>[]) => (q: RecordedQuery) =>
  q.filters().some((f) => f.col === "org_id" && f.val === ORG) ? rows : [];
const listedStops = (rows: Record<string, unknown>[]) => (q: RecordedQuery) => {
  if (!q.filters().some((f) => f.col === "org_id" && f.val === ORG)) return [];
  const listedOnly = q.filters().some((f) => f.col === "mcleod_removed_at" && f.val === null);
  return rows.filter((s) => !listedOnly || s.mcleod_removed_at === null).map(({ mcleod_removed_at: _r, ...rest }) => rest);
};

describe("listUncoveredLoads", () => {
  it("lists only loads the board calls uncovered, with their listed stops in order and their charge", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        loads: orgOnly([
          load(A),
          // Short only a driver: still uncovered by the board's rule.
          load(B, { vehicle_id: "33333333-3333-4333-8333-333333333333" }),
          // Covered: a driver and a truck.
          load(C, { driver_id: "22222222-2222-4222-8222-222222222222", vehicle_id: "33333333-3333-4333-8333-333333333333" }),
        ]),
        load_stops: listedStops([
          stop(A, 2), stop(A, 1), stop(A, 3, { mcleod_removed_at: "2026-12-09T16:00:00Z" }), stop(B, 1),
        ]),
        load_charges: orgOnly([{ load_id: A, total_charge: "1850.00", linehaul: "1700", other_charges: "150", currency: "USD", billed_miles: "612", order_loaded_movements: 1 }]),
      },
    });
    const { loads, truncated } = await listUncoveredLoads(rec.client, ORG);
    expect(truncated).toBe(false);
    expect(loads.map((l) => l.id)).toEqual([A, B]);
    const a = loads[0]!;
    expect(a.stops.map((s) => s.seq)).toEqual([1, 2]);
    expect(a.stops[0]).toMatchObject({ kind: "pickup", lat: 42.6, lon: -83.9, appointmentStart: "2026-12-11T14:00:00Z" });
    expect(a.weightLbs).toBe(42000);
    expect(a.charges?.total_charge).toBe(1850);
    expect(loads[1]!.charges).toBeNull();
    expectOrgScoped(rec, ORG);
  });

  it("asks for open, unplanned, unclosed loads only, and stops McLeod still lists", async () => {
    const rec = createSupabaseRecorder({ tables: { loads: orgOnly([load(A)]), load_stops: listedStops([stop(A, 1)]) } });
    await listUncoveredLoads(rec.client, ORG);
    const q = rec.forTable("loads")[0]!;
    expect(q.filters()).toEqual(
      expect.arrayContaining([
        { col: "status", val: ["pending_approval", "draft"] },
        { col: "external_closed_at", val: null },
      ]),
    );
    expect(rec.forTable("load_stops")[0]!.filters()).toEqual(expect.arrayContaining([{ col: "mcleod_removed_at", val: null }]));
  });

  it("says so when the list reached its cap, rather than cutting it silently", async () => {
    const many = Array.from({ length: UNCOVERED_CAP }, (_, i) => load(`${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`));
    const rec = createSupabaseRecorder({ tables: { loads: orgOnly(many) } });
    expect((await listUncoveredLoads(rec.client, ORG)).truncated).toBe(true);
  });

  it("fails the read when the loads table cannot be read, never answers an empty list", async () => {
    const rec = createSupabaseRecorder({ tables: { loads: { data: null, error: { message: "boom" } } } });
    await expect(listUncoveredLoads(rec.client, ORG)).rejects.toThrow("boom");
  });
});
