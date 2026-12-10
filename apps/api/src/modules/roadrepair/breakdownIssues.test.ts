import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { approveBreakdownIssue, readProposedBreakdownIssues } from "./breakdownIssues.js";

// RW-R3b's read half (D-RW55, D-RW60): what lane W's screen lists — a proposal on an OPEN case with no approval yet,
// 0753's own rule read back — and a person's approval through 0753's door, its refusals as answers.
const ORG = "org-1";
const caseRow = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, unit_kind: "truck", vehicle_id: `veh-${id}`, trailer_id: null, status: "open", version: 4, ...over });
const proposedEv = (id: string, at: string, name = "Air leak, rear axle") => ({
  breakdown_id: id, kind: "issue_proposed", created_at: at,
  payload: { name, description: "Driver hears it at the gladhands", priority: "MEDIUM", component: "013-001", run_id: `run-${id}` },
});

describe("readProposedBreakdownIssues (RW-R3b)", () => {
  it("lists a proposal waiting for approval with the exact words, the version to approve at, and the run; every read the org's", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        breakdowns: [caseRow("bd-1"), caseRow("bd-2"), caseRow("bd-3")],
        breakdown_events: [
          proposedEv("bd-2", "2026-12-10T12:00:00Z", "Second"),
          proposedEv("bd-1", "2026-12-10T10:00:00Z"),
          // bd-3: proposed and already approved — waits for nobody.
          proposedEv("bd-3", "2026-12-10T09:00:00Z"),
          { breakdown_id: "bd-3", kind: "issue_approved", created_at: "2026-12-10T09:30:00Z", payload: { approved_version: 4 } },
        ],
      },
    });
    const got = await readProposedBreakdownIssues(rec.client, ORG);
    expect(got.map((g) => g.breakdownId)).toEqual(["bd-1", "bd-2"]);
    expect(got[0]).toEqual({
      breakdownId: "bd-1", version: 4, unitKind: "truck", vehicleId: "veh-bd-1", trailerId: null,
      name: "Air leak, rear axle", description: "Driver hears it at the gladhands", priority: "MEDIUM", component: "013-001",
      runId: "run-bd-1", proposedAt: "2026-12-10T10:00:00.000Z",
    });
    expectOrgScoped(rec, ORG);
  });

  it("⚠ a proposal on a case somebody moved on (not open) is not listed — 0753 would refuse its approval", async () => {
    const rec = createSupabaseRecorder({
      tables: { breakdowns: [caseRow("bd-1", { status: "driver_sent" })], breakdown_events: [proposedEv("bd-1", "2026-12-10T10:00:00Z")] },
    });
    expect(await readProposedBreakdownIssues(rec.client, ORG)).toEqual([]);
  });

  it("no open case reads no event at all", async () => {
    const rec = createSupabaseRecorder({ tables: { breakdowns: [], breakdown_events: [proposedEv("bd-1", "2026-12-10T10:00:00Z")] } });
    expect(await readProposedBreakdownIssues(rec.client, ORG)).toEqual([]);
    expect(rec.forTable("breakdown_events")).toHaveLength(0);
  });

  it("⚠ the open cases' ids go to the events read in chunks of 100 (an unchunked list once broke every read)", async () => {
    const many = Array.from({ length: 250 }, (_, i) => caseRow(`bd-${i}`));
    const rec = createSupabaseRecorder({ tables: { breakdowns: many, breakdown_events: [] } });
    await readProposedBreakdownIssues(rec.client, ORG);
    expect(rec.forTable("breakdown_events")).toHaveLength(3);
    expectOrgScoped(rec, ORG);
  });

  it("a failed read throws — the screen shows the failure, never an empty list", async () => {
    const rec = createSupabaseRecorder({ tables: { breakdowns: { error: { message: "statement timeout" } } } as never });
    await expect(readProposedBreakdownIssues(rec.client, ORG)).rejects.toThrow(/statement timeout/);
  });
});

describe("approveBreakdownIssue (RW-R3b)", () => {
  it("calls 0753's door with the person and the version they saw", async () => {
    const rec = createSupabaseRecorder({ rpc: { approve_breakdown_issue: { id: "bd-1", status: "open", version: 5 } } });
    expect(await approveBreakdownIssue(rec.client, ORG, "user-1", "bd-1", 4)).toEqual({ id: "bd-1", status: "open", version: 5 });
    expect(rec.rpcs()).toEqual([{ fn: "approve_breakdown_issue", args: { p_org: ORG, p_actor: "user-1", p_id: "bd-1", p_version: 4 } }]);
  });

  it("⚠ the door's refusals are answers: a stale version is a conflict, an approved one invalid_action", async () => {
    for (const [code, want] of [["BD002", "conflict"], ["BD003", "invalid_action"], ["BD001", "not_found"]] as const) {
      const rec = createSupabaseRecorder({ rpc: { approve_breakdown_issue: { error: { code, message: "refused" } } } });
      expect(await approveBreakdownIssue(rec.client, ORG, "user-1", "bd-1", 3)).toMatchObject({ code: want });
    }
  });

  it("a fault (not a SQLSTATE answer) throws", async () => {
    const rec = createSupabaseRecorder({ rpc: { approve_breakdown_issue: { error: { code: "57014", message: "statement timeout" } } } });
    await expect(approveBreakdownIssue(rec.client, ORG, "user-1", "bd-1", 4)).rejects.toThrow(/statement timeout/);
  });
});
