import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../testing/postgrestFixture.js";
import { listRepairClosesForCheckback, reopenBreakdownAsPolicy } from "./breakdownCheckbacks.js";

// RW-R5 slice 2 (D-RW85): the check-back's close list and 0774's reopen door. Fixtures invented.
const ORG = "00000000-0000-4000-8000-0000000000f1";
const OTHER = "00000000-0000-4000-8000-0000000000f2";
const row = (id: string, o: Record<string, unknown> = {}) => ({
  id, org_id: ORG, unit_kind: "truck", vehicle_id: "v-1", trailer_id: null, status: "closed", opened_from: "stop_lamp", problem_chips: [],
  problem_note: null, can_move: null, loaded: null, hazmat: null, reefer_running: null, origin_lat: null, origin_lng: null, origin_source: null,
  origin_at: null, chosen_shop_id: null, fleetpal_work_order_id: null, close_reason: "repaired_in_shop", closed_at: "2026-12-09T15:00:00.000Z",
  version: 3, created_at: "2026-12-08T10:00:00.000Z", updated_at: "2026-12-09T15:00:00.000Z", opened_by_policy: null, ...o,
});

describe("listRepairClosesForCheckback", () => {
  it("only this org's truck cases closed repaired_in_shop inside the window, oldest close first", async () => {
    const rec = createSupabaseRecorder({ tables: { breakdowns: postgrestFixture([
      row("late", { closed_at: "2026-12-10T12:00:00.000Z" }),
      row("in", { closed_at: "2026-12-09T15:00:00.000Z" }),
      row("early-in", { closed_at: "2026-12-04T15:00:00.000Z" }),
      row("too-old", { closed_at: "2026-12-01T15:00:00.000Z" }),
      row("road", { close_reason: "repaired_on_road" }),
      row("towed", { close_reason: "towed_in" }),
      row("trailer", { unit_kind: "trailer", vehicle_id: null, trailer_id: "t-1" }),
      row("open", { status: "open", close_reason: null, closed_at: null }),
      row("theirs", { org_id: OTHER }),
    ]) } });
    const got = await listRepairClosesForCheckback(rec.client, ORG, "2026-12-03T16:00:00.000Z", "2026-12-09T16:00:00.000Z");
    expect(got.map((c) => c.id)).toEqual(["early-in", "in"]);
    expect(got[0]).toMatchObject({ unitKind: "truck", vehicleId: "v-1", closeReason: "repaired_in_shop", version: 3 });
    expectOrgScoped(rec, ORG);
  });
});

describe("reopenBreakdownAsPolicy", () => {
  it("calls 0774's door with the run, version and why; a refusal is an answer, a fault throws", async () => {
    const ok = createSupabaseRecorder({ rpc: { reopen_breakdown_as_policy: { id: "bd-1", status: "open", version: 4 } } });
    expect(await reopenBreakdownAsPolicy(ok.client, ORG, "policy:repairs_checkback", "run-1", "bd-1", 3, "driver says not fixed")).toEqual({ id: "bd-1", status: "open", version: 4 });
    expect(ok.rpcs()).toEqual([{ fn: "reopen_breakdown_as_policy", args: { p_org: ORG, p_policy: "policy:repairs_checkback", p_run: "run-1", p_id: "bd-1", p_version: 3, p_why: "driver says not fixed" } }]);
    const refused = createSupabaseRecorder({ rpc: { reopen_breakdown_as_policy: { error: { code: "BD003", message: "another case open" } } } });
    expect(await reopenBreakdownAsPolicy(refused.client, ORG, "p", "run-1", "bd-1", 3, "x")).toMatchObject({ code: expect.any(String) });
    const fault = createSupabaseRecorder({ rpc: { reopen_breakdown_as_policy: { error: { code: "57014", message: "timeout" } } } });
    await expect(reopenBreakdownAsPolicy(fault.client, ORG, "p", "run-1", "bd-1", 3, "x")).rejects.toThrow("timeout");
  });
});
