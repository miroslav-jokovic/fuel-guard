import { beforeEach, describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readIdleBreakdown, readIdleDriverBoard } from "./fuelIdleVerdict.js";
import { __resetIdleCostBasisCache } from "./idleCostBasis.js";

/**
 * The server's reads of the Idling page's Trucks and Drivers tabs (AIN-2, Ask AI's `idle_report
 * by=truck|driver`). The arithmetic is shared and tested there (`idleDriverBoard.test.ts`,
 * `idleFleetVerdict.test.ts`); this pins the I/O: every read org-scoped (the service role bypasses
 * RLS), names applied, and an empty range answered as empty rather than as a fleet of zeros.
 */

const ORG = "org-1";
const H = 3600;
const rollup = (vehicle_id: string, day: string, attributed_driver_id: string | null) => ({
  vehicle_id, day, drive_sec: 8 * H, idle_sec: 10 * H, off_sec: 6 * H, coverage_sec: 24 * H,
  managed_idle_sec: 0, continuous_idle_sec: 10 * H, rest_idle_sec: 10 * H, work_idle_sec: 0, other_idle_sec: 0,
  optimized_envelope_inside_sec: 0, optimized_envelope_outside_sec: 0, optimized_envelope_unknown_sec: 0,
  optimized_envelope_ambiguous_sec: 0, optimized_envelope_status: "not_applicable", optimized_envelope_source: "none",
  hos_rest_sec: 10 * H, hos_work_sec: 0, hos_unknown_sec: 0, hos_ambiguous_sec: 0, hos_grace_sec: 0,
  hos_evidence_status: "sufficient", attributed_driver_id,
});
const DAYS = ["2026-10-01", "2026-10-02", "2026-10-03"];

const recorder = (rows: unknown[]) =>
  createSupabaseRecorder({
    tables: {
      idle_rollup_days: rows,
      vehicles: [{ id: "t1", unit_number: "748", has_apu: true, has_optimized_idle: null, idle_capability: "unknown" }],
      fuel_price_days: [],
      drivers: [{ id: "d1", full_name: "Ana Diaz" }],
      idle_settings: [],
    },
  });

beforeEach(() => __resetIdleCostBasisCache());

describe("readIdleDriverBoard / readIdleBreakdown — the Idling tabs, server-side", () => {
  it("names each driver from this org's roster, and filters org_id on every read", async () => {
    const rec = recorder(DAYS.map((d) => rollup("t1", d, "d1")));
    const board = await readIdleDriverBoard(rec.client, ORG, DAYS[0]!, DAYS[2]!);
    expect(board.map((r) => r.driverName)).toEqual(["Ana Diaz"]);
    expect(board[0]!.idleH).toBe(30);
    expectOrgScoped(rec, ORG);
  });

  it("the Trucks tab's rows carry the unit number, org-scoped", async () => {
    const rec = recorder(DAYS.map((d) => rollup("t1", d, "d1")));
    const b = await readIdleBreakdown(rec.client, ORG, DAYS[0]!, DAYS[2]!);
    expect(b!.trucks.map((t) => t.unit)).toEqual(["748"]);
    expectOrgScoped(rec, ORG);
  });

  it("a range with nothing recorded is empty, not a board of zeros", async () => {
    expect(await readIdleDriverBoard(recorder([]).client, ORG, DAYS[0]!, DAYS[2]!)).toEqual([]);
    expect(await readIdleBreakdown(recorder([]).client, ORG, DAYS[0]!, DAYS[2]!)).toBeNull();
  });
});
