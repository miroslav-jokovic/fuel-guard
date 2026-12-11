import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readRunSucceededActions } from "./storeReads.js";

// RW-B4 (lane B): a run's own completed actions through one capability — how `repair_bills` settles its ledger, and
// (0770, audit B#3) which case each bill went to.
const ORG = "org-1";
describe("a run's own completed actions (ops, for RW-B4)", () => {
  it("reads only this run's succeeded actions through the one capability, on the one org, newest result per step", async () => {
    const rec = createSupabaseRecorder({
      tables: { ops_actions: [{ step_key: "hand_off", result: { caseId: "case-2" } }, { step_key: "hand_off", result: { caseId: "case-1" } }] },
    });
    expect(await readRunSucceededActions(rec.client, ORG, "run-1", "followups.open_case")).toEqual([
      { stepKey: "hand_off", result: { caseId: "case-2" } },
    ]);
    expect(rec.queries[0]!.filters()).toEqual(expect.arrayContaining([
      { col: "run_id", val: "run-1" }, { col: "capability_key", val: "followups.open_case" }, { col: "status", val: "succeeded" },
    ]));
    expectOrgScoped(rec, ORG);
  });

  it("an action that recorded no result answers null", async () => {
    const rec = createSupabaseRecorder({ tables: { ops_actions: [{ step_key: "hand_off", result: null }] } });
    expect(await readRunSucceededActions(rec.client, ORG, "run-1", "followups.open_case")).toEqual([{ stepKey: "hand_off", result: null }]);
  });
});
