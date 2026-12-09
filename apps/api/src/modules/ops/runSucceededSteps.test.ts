import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readRunSucceededSteps } from "./storeReads.js";

// RW-B4 (lane B): a run's own completed actions through one capability — how `repair_bills` settles its ledger.
const ORG = "org-1";
describe("a run's own completed actions (ops, for RW-B4)", () => {
  it("reads only this run's succeeded actions through the one capability, on the one org", async () => {
    const rec = createSupabaseRecorder({ tables: { ops_actions: [{ step_key: "hand_off" }, { step_key: "hand_off" }] } });
    expect(await readRunSucceededSteps(rec.client, ORG, "run-1", "followups.open_case")).toEqual(["hand_off"]);
    expect(rec.queries[0]!.filters()).toEqual(expect.arrayContaining([
      { col: "run_id", val: "run-1" }, { col: "capability_key", val: "followups.open_case" }, { col: "status", val: "succeeded" },
    ]));
    expectOrgScoped(rec, ORG);
  });
});
