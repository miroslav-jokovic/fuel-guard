import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../testing/postgrestFixture.js";
import { linkBreakdownRepeatAsPolicy, readRecentRepairCase } from "./breakdownRepeats.js";

// RW-R5 slice 3 (D-RW81): the unit's newest repair closed in the window, and 0774's link door. Fixtures invented.
const ORG = "00000000-0000-4000-8000-0000000000d1";
const OTHER = "00000000-0000-4000-8000-0000000000d2";
const row = (id: string, o: Record<string, unknown> = {}) => ({ id, org_id: ORG, vehicle_id: "v-1", trailer_id: null, status: "closed", close_reason: "repaired_in_shop", closed_at: "2026-12-05T10:00:00.000Z", ...o });

describe("readRecentRepairCase", () => {
  it("the newest repair closed since the line on this unit, with its opened/signal events; org-scoped", async () => {
    const rec = createSupabaseRecorder({ tables: {
      breakdowns: postgrestFixture([
        row("old", { closed_at: "2026-12-01T10:00:00.000Z" }),
        row("newest", { closed_at: "2026-12-09T10:00:00.000Z" }),
        row("not-needed", { close_reason: "not_needed", closed_at: "2026-12-10T10:00:00.000Z" }),
        row("theirs", { org_id: OTHER, closed_at: "2026-12-10T11:00:00.000Z" }),
        row("other-truck", { vehicle_id: "v-2", closed_at: "2026-12-10T12:00:00.000Z" }),
      ]),
      breakdown_events: postgrestFixture([
        { org_id: ORG, breakdown_id: "newest", kind: "opened", payload: { signal: { facts: { vmrsSystems: ["017"] } } } },
        { org_id: ORG, breakdown_id: "newest", kind: "note", payload: {} },
      ]),
    } });
    const r = await readRecentRepairCase(rec.client, ORG, { kind: "truck", vehicleId: "v-1" }, "2026-11-11T00:00:00.000Z");
    expect(r).toEqual({ id: "newest", events: [{ kind: "opened", payload: { signal: { facts: { vmrsSystems: ["017"] } } } }] });
    expectOrgScoped(rec, ORG);
  });

  it("nothing in the window is null", async () => {
    const rec = createSupabaseRecorder({ tables: { breakdowns: postgrestFixture([row("old", { closed_at: "2026-10-01T10:00:00.000Z" })]), breakdown_events: postgrestFixture([]) } });
    expect(await readRecentRepairCase(rec.client, ORG, { kind: "truck", vehicleId: "v-1" }, "2026-11-11T00:00:00.000Z")).toBeNull();
  });
});

describe("linkBreakdownRepeatAsPolicy", () => {
  it("calls 0774's door; a refusal is an answer, a fault throws", async () => {
    const ok = createSupabaseRecorder({ rpc: { link_breakdown_repeat_as_policy: { id: "new", linked: true } } });
    expect(await linkBreakdownRepeatAsPolicy(ok.client, ORG, "policy:repairs", "new", "old", "017")).toEqual({ id: "new", linked: true });
    expect(ok.rpcs()).toEqual([{ fn: "link_breakdown_repeat_as_policy", args: { p_org: ORG, p_policy: "policy:repairs", p_id: "new", p_prior: "old", p_system: "017" } }]);
    const refused = createSupabaseRecorder({ rpc: { link_breakdown_repeat_as_policy: { error: { code: "BD003", message: "not a recent repair" } } } });
    expect(await linkBreakdownRepeatAsPolicy(refused.client, ORG, "p", "new", "old", null)).toMatchObject({ code: expect.any(String) });
    const fault = createSupabaseRecorder({ rpc: { link_breakdown_repeat_as_policy: { error: { code: "57014", message: "timeout" } } } });
    await expect(linkBreakdownRepeatAsPolicy(fault.client, ORG, "p", "new", "old", null)).rejects.toThrow("timeout");
  });
});
