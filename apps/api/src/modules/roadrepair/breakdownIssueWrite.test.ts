import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readBreakdownIssueActsByRun, readBreakdownIssueForWrite, recordBreakdownIssue } from "./breakdownIssueWrite.js";

// R#6 reader (b): what lane F's `fleetpal.create_issue` reads and records, read back from 0753's events.
const ORG = "org-1";
const CASE = "bd-1";
const caseRow = { id: CASE, org_id: ORG, unit_kind: "trailer", vehicle_id: null, trailer_id: "trl-1", version: 6 };
const LONG_NAME = "N".repeat(150);
const proposed = { breakdown_id: CASE, kind: "issue_proposed", actor_id: null, created_at: "2026-12-10T10:00:00Z",
  payload: { name: LONG_NAME, description: "Air leak at the rear gladhands", priority: "HIGH", component: "013-001", run_id: "run-1" } };
const approved = { breakdown_id: CASE, kind: "issue_approved", actor_id: "user-9", created_at: "2026-12-10T10:10:00Z", payload: { approved_version: 5 } };
const recorded = (run: string) => ({ breakdown_id: CASE, kind: "issue_recorded", actor_id: null, created_at: "2026-12-10T10:20:00Z", payload: { fleetpal_issue_id: "fp-77", run_id: run } });

describe("readBreakdownIssueForWrite (R#6 b)", () => {
  it("reads the proposal's words exactly (a 150-character name is never cut — R#5), the approver, the unit and version", async () => {
    const rec = createSupabaseRecorder({ tables: { breakdowns: [caseRow], breakdown_events: [proposed, approved] } });
    expect(await readBreakdownIssueForWrite(rec.client, ORG, CASE)).toEqual({
      id: CASE, name: LONG_NAME, description: "Air leak at the rear gladhands", component: "013-001", priority: "HIGH",
      approvedBy: "user-9", unitKind: "trailer", vehicleId: null, trailerId: "trl-1", version: 6,
    });
    expectOrgScoped(rec, ORG);
  });

  it("⚠ not approved yet: approvedBy is null — lane F's approval proof refuses the write", async () => {
    const rec = createSupabaseRecorder({ tables: { breakdowns: [caseRow], breakdown_events: [proposed] } });
    expect(await readBreakdownIssueForWrite(rec.client, ORG, CASE)).toMatchObject({ approvedBy: null });
  });

  it("no case in this org, or nothing proposed on it, is null", async () => {
    const none = createSupabaseRecorder({ tables: { breakdowns: [], breakdown_events: [proposed] } });
    expect(await readBreakdownIssueForWrite(none.client, ORG, CASE)).toBeNull();
    const bare = createSupabaseRecorder({ tables: { breakdowns: [caseRow], breakdown_events: [] } });
    expect(await readBreakdownIssueForWrite(bare.client, ORG, CASE)).toBeNull();
  });
});

describe("readBreakdownIssueActsByRun (R#6 b)", () => {
  it("counts only the issue_recorded acts the named run wrote", async () => {
    const rec = createSupabaseRecorder({ tables: { breakdowns: [caseRow], breakdown_events: [proposed, approved, recorded("run-2")] } });
    expect(await readBreakdownIssueActsByRun(rec.client, ORG, CASE, "run-2")).toEqual({ recordedByRun: 1 });
    expect(await readBreakdownIssueActsByRun(rec.client, ORG, CASE, "run-3")).toEqual({ recordedByRun: 0 });
    expectOrgScoped(rec, ORG);
  });

  it("no case in this org is null", async () => {
    const rec = createSupabaseRecorder({ tables: { breakdowns: [], breakdown_events: [] } });
    expect(await readBreakdownIssueActsByRun(rec.client, ORG, CASE, "run-2")).toBeNull();
  });
});

describe("recordBreakdownIssue (R#6 b)", () => {
  it("calls 0753's door with the policy, run and FleetPal id", async () => {
    const rec = createSupabaseRecorder({ rpc: { record_breakdown_issue: { id: CASE, version: 7, recorded: true } } });
    expect(await recordBreakdownIssue(rec.client, ORG, "policy:repairs", "run-2", CASE, "fp-77")).toEqual({ id: CASE, version: 7, recorded: true });
    expect(rec.rpcs()).toEqual([{ fn: "record_breakdown_issue", args: { p_org: ORG, p_policy: "policy:repairs", p_run: "run-2", p_id: CASE, p_fleetpal_issue: "fp-77" } }]);
  });

  it("⚠ R#6: BD006 (a DIFFERENT FleetPal issue already recorded) is answered fleetpal_conflict, never thrown as a fault", async () => {
    const rec = createSupabaseRecorder({ rpc: { record_breakdown_issue: { error: { code: "BD006", message: "fleetpal_conflict" } } } });
    expect(await recordBreakdownIssue(rec.client, ORG, "policy:repairs", "run-2", CASE, "fp-other")).toMatchObject({ status: 409, code: "fleetpal_conflict" });
  });

  it("a fault throws", async () => {
    const rec = createSupabaseRecorder({ rpc: { record_breakdown_issue: { error: { code: "57014", message: "statement timeout" } } } });
    await expect(recordBreakdownIssue(rec.client, ORG, "policy:repairs", "run-2", CASE, "fp-77")).rejects.toThrow(/statement timeout/);
  });
});
