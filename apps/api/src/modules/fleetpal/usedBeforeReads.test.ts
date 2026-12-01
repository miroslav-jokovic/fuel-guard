import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { testEnv } from "../../testing/testEnv.js";

/**
 * The "used before" reader (REPAIR-SEARCH-PLAN RS3). 0674's matrix proves what the function returns;
 * this proves the reader asks for the org, the stores and the window it was given, and that a VMRS code
 * outage still shows the repairs — under "unknown", flagged — instead of hiding a shop we have used.
 */

const codes = vi.hoisted(() => ({ impl: async (): Promise<Map<string, string | null> | null> => new Map() }));
vi.mock("./componentCodes.js", () => ({ readComponentCodes: (..._a: unknown[]) => codes.impl() }));

const { readUsedBefore } = await import("./usedBeforeReads.js");

const ORG = "11111111-1111-1111-1111-111111111111";
const env = testEnv();
const ROW = {
  vendor_location_id: "LOC_KNI", work_order_id: "WOa", reference_number: "WO-1", completed: "2026-10-01T12:00:00Z",
  amount: "640.00", component_ids: ["COMP_BRAKE"], later_component_ids: ["COMP_BRAKE"],
};
const recorder = (rows: unknown[]) => createSupabaseRecorder({ rpc: () => rows });

beforeEach(() => {
  codes.impl = async () => new Map([["COMP_BRAKE", "013-001-001"]]);
});

describe("readUsedBefore", () => {
  it("asks 0674 for this org's stores, 24 months back, with the 30-day comeback window", async () => {
    const rec = recorder([ROW]);
    await readUsedBefore(rec.client, env, ORG, ["LOC_KNI", "LOC_KNI", "LOC_B"], new Date("2026-11-30T00:00:00Z"));
    const call = rec.rpcs()[0]!;
    expect(call.fn).toBe("fleetpal_repairs_at_locations");
    expect(call.args).toEqual({ p_org: ORG, p_location_ids: ["LOC_KNI", "LOC_B"], p_since: "2024-11-30T00:00:00.000Z", p_comeback_days: 30 });
  });

  it("summarises by system with the codes it resolved", async () => {
    const answer = await readUsedBefore(recorder([ROW]).client, env, ORG, ["LOC_KNI"]);
    expect(answer.codesUnavailable).toBe(false);
    expect(answer.stores[0]!.systems[0]).toMatchObject({ system: "013", repairs: 1, comebacks: 1, medianAmount: 640 });
  });

  it("⚠ a code outage still shows the repairs — under 'unknown', and says so", async () => {
    codes.impl = async () => { throw new Error("fleetpal 503"); };
    const answer = await readUsedBefore(recorder([ROW]).client, env, ORG, ["LOC_KNI"]);
    expect(answer.codesUnavailable).toBe(true);
    expect(answer.stores[0]).toMatchObject({ vendorLocationId: "LOC_KNI", repairs: 1 });
    expect(answer.stores[0]!.systems[0]!.system).toBe("unknown");
  });

  it("no stores asked → no call at all", async () => {
    const rec = recorder([]);
    expect(await readUsedBefore(rec.client, env, ORG, [])).toEqual({ stores: [], codesUnavailable: false });
    expect(rec.rpcs()).toEqual([]);
  });

  it("a database error is an error, not an empty history", async () => {
    const rec = createSupabaseRecorder({ rpc: () => ({ data: null, error: { message: "statement timeout" } }) });
    await expect(readUsedBefore(rec.client, env, ORG, ["LOC_KNI"])).rejects.toThrow("statement timeout");
  });
});
