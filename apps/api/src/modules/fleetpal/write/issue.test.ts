import { describe, expect, it } from "vitest";
import { fleetpalIssueMarker } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { fakeFleetpal, type Fault } from "./fakeFleetpal.js";
import { runFleetpalIssue, type FleetpalIssueDeps } from "./issue.js";
import type { BreakdownForIssue } from "./ports.js";

/**
 * D-RW55: `fleetpal.create_issue` written from a breakdown case, not a 360 work order — against the in-memory FleetPal,
 * through the real client, with lane R's port as a recorder (it is typed only until 0753).
 */

const ORG = "11111111-1111-1111-1111-111111111111";
const CASE = "22222222-2222-4222-8222-222222222222";
const TRAILER = "33333333-3333-4333-8333-333333333333";
const RUN = "66666666-6666-4666-8666-666666666666";
const APPROVER = "77777777-7777-4777-8777-777777777777";
/** The case's version when the run planned the action. */
const PLANNED = 3;

const approvedCase = (over: Partial<BreakdownForIssue> = {}): BreakdownForIssue => ({
  id: CASE,
  name: "Marker lamp out, left rear",
  description: "Can wait for the next yard visit; driver reports it flickers.",
  componentFleetpalId: "cmpLamp",
  unit: { unitKind: "trailer", vehicleId: null, trailerId: TRAILER },
  priority: "LOW",
  approvedBy: APPROVER,
  version: PLANNED,
  ...over,
});

/** Lane R's case as a recorder: `record` raises the version once per NEW id and counts the run's own acts. */
function caseStore(initial: BreakdownForIssue) {
  let current = structuredClone(initial);
  let issueId: string | null = null;
  const acts: Array<{ runId: string; issueId: string }> = [];
  const reads: string[] = [];
  return {
    get current() {
      return current;
    },
    set(over: Partial<BreakdownForIssue>) {
      current = { ...current, ...over };
    },
    acts,
    reads,
    port: {
      read: async (orgId: string, id: string) => {
        reads.push(orgId);
        return orgId === ORG && id === current.id ? structuredClone(current) : null;
      },
      readApproval: async (orgId: string, id: string, runId: string) => {
        reads.push(orgId);
        return orgId === ORG && id === current.id ? { recordedByRun: acts.filter((a) => a.runId === runId).length } : null;
      },
      record: async (orgId: string, runId: string, id: string, fleetpalIssueId: string) => {
        if (orgId !== ORG || id !== current.id) return { refused: true as const, code: "not_found", message: "Case not found" };
        if (issueId === fleetpalIssueId) return { version: current.version };
        if (issueId) return { refused: true as const, code: "fleetpal_conflict", message: "already records a different issue" };
        issueId = fleetpalIssueId;
        acts.push({ runId, issueId });
        current = { ...current, version: current.version + 1 };
        return { version: current.version };
      },
    },
  };
}

function setup(opts: { breakdown?: BreakdownForIssue; faults?: Fault[]; units?: string[]; grants?: Array<{ role: string; permission: string; allowed: boolean }> } = {}) {
  const fp = fakeFleetpal({ faults: opts.faults });
  const store = caseStore(opts.breakdown ?? approvedCase());
  const rec = createSupabaseRecorder({
    tables: {
      fleetpal_units: (q) =>
        q.filters().some((f) => f.col === "trailer_id" && f.val === TRAILER) ? (opts.units ?? ["UN07"]).map((fleetpal_id) => ({ fleetpal_id })) : [],
      memberships: (q) => (q.filters().some((f) => f.col === "user_id" && f.val === APPROVER) ? [{ role: "fleet_manager" }] : []),
      org_role_permissions: opts.grants ?? [],
    },
  });
  const deps: FleetpalIssueDeps = {
    admin: rec.client,
    breakdowns: store.port,
    writerFor: async (orgId) => (orgId === ORG ? fp.writer : null),
    now: () => new Date("2026-12-09T18:00:00Z"),
  };
  const run = (request: unknown = { breakdownId: CASE, runId: RUN, version: PLANNED }) => runFleetpalIssue(deps, { orgId: ORG, request });
  return { fp, store, rec, deps, run };
}

describe("an issue is written from the breakdown case a person approved (D-RW55)", () => {
  it("writes one issue on the case's unit, with the approved name, description, component and priority, and records its id", async () => {
    const { fp, store, run } = setup();
    const out = await run();
    expect(out).toEqual({ kind: "done", ids: { issueId: fp.issues[0]!.id }, wrote: ["issue"], approvedBy: APPROVER, approvedVersion: PLANNED });
    expect(fp.issues).toHaveLength(1);
    expect(fp.issues[0]).toMatchObject({ unit: "UN07", component: "cmpLamp", priority: "LOW", name: "Marker lamp out, left rear" });
    expect(fp.issues[0]!.description).toBe(`Can wait for the next yard visit; driver reports it flickers. ${fleetpalIssueMarker(CASE)}`);
    expect(store.acts).toEqual([{ runId: RUN, issueId: fp.issues[0]!.id }]);
  });

  // Audit 2026-12-09 R#5: the name FleetPal gets is the one a person approved — never cut, never rebuilt.
  it("sends a 150-character approved name whole, and refuses a longer one rather than cutting it", async () => {
    const ok = setup({ breakdown: approvedCase({ name: "x".repeat(150) }) });
    expect((await ok.run()).kind).toBe("done");
    expect(ok.fp.issues[0]!.name).toBe("x".repeat(150));
    const long = setup({ breakdown: approvedCase({ name: "x".repeat(151) }) });
    expect(await long.run()).toEqual({ kind: "refused", reason: "case_name_too_long: 151 characters, FleetPal takes 150" });
    expect(long.fp.calls).toEqual([]);
  });

  it("an approved case with no description sends only our marker as the description", async () => {
    const { fp, run } = setup({ breakdown: approvedCase({ description: "" }) });
    expect((await run()).kind).toBe("done");
    expect(fp.issues[0]!.description).toBe(fleetpalIssueMarker(CASE));
  });

  it("⚠ a run resumed after its own record finds the issue by the case's marker and writes nothing twice", async () => {
    const { fp, store, run } = setup();
    await run();
    expect(store.current.version).toBe(PLANNED + 1); // the run's own act — not a stale version
    expect(await run()).toMatchObject({ kind: "done", wrote: [], ids: { issueId: fp.issues[0]!.id } });
    expect(fp.posts("/v1/issues")).toBe(1);
  });

  it("⚠ a create that timed out after FleetPal stored it is unconfirmed, and the next run finds it instead of writing again", async () => {
    const { fp, store, run } = setup({ faults: [{ when: "POST /v1/issues", kind: "timeout_after_write" }] });
    expect((await run()).kind).toBe("unconfirmed");
    expect(store.acts).toEqual([]);
    expect(await run()).toMatchObject({ kind: "done", wrote: [], ids: { issueId: fp.issues[0]!.id } });
    expect(fp.issues).toHaveLength(1);
  });
});

describe("the executor proves the case's approval before FleetPal is reached (D-RW41, D-RW55)", () => {
  it("refuses a case nobody approved", async () => {
    const { fp, run } = setup({ breakdown: approvedCase({ approvedBy: null }) });
    expect(await run()).toEqual({ kind: "refused", reason: "case_not_approved: no approver recorded" });
    expect(fp.calls).toEqual([]);
  });

  it("refuses a stale version: a person's act on the case after the plan stops the write", async () => {
    const { fp, store, run } = setup();
    store.set({ version: PLANNED + 1 });
    expect(await run()).toMatchObject({ kind: "refused", reason: expect.stringMatching(/^stale_version: planned at version 3, the case is at 4 with 0/) });
    expect(fp.calls).toEqual([]);
  });

  it("refuses an approver whose role no longer holds maintenance.approve_work_orders", async () => {
    const { fp, run } = setup({ grants: [{ role: "fleet_manager", permission: "maintenance.approve_work_orders", allowed: false }] });
    expect(await run()).toEqual({ kind: "refused", reason: "approver_lacks_permission: the fleet_manager role does not hold maintenance.approve_work_orders" });
    expect(fp.calls).toEqual([]);
  });

  it("refuses a case this org does not hold, a request naming an order, and an org with no FleetPal key", async () => {
    const { fp, run, deps } = setup();
    expect(await run({ breakdownId: "44444444-4444-4444-8444-444444444444", runId: RUN, version: PLANNED })).toEqual({ kind: "refused", reason: "case_not_found" });
    expect((await run({ repairWorkOrderId: CASE, runId: RUN, version: PLANNED })).kind).toBe("refused");
    expect((await run({ breakdownId: CASE, runId: RUN, version: PLANNED, priority: "CRITICAL" })).kind).toBe("refused");
    deps.writerFor = async () => null;
    expect(await run()).toEqual({ kind: "refused", reason: "fleetpal_not_connected" });
    expect(fp.calls).toEqual([]);
  });
});

describe("refusing rather than choosing", () => {
  it.each([
    [{ componentFleetpalId: null }, "case_missing_component"],
    [{ priority: null }, "case_missing_priority"],
    [{ name: "  " }, "case_missing_name"],
    [{ unit: { unitKind: "trailer" as const, vehicleId: null, trailerId: null } }, "missing_unit"],
  ])("stops on a case missing a fact (%o) before any FleetPal call", async (over, reason) => {
    const { fp, run } = setup({ breakdown: approvedCase(over) });
    expect(await run()).toEqual({ kind: "refused", reason });
    expect(fp.calls).toEqual([]);
  });

  it("stops on two active FleetPal units for the trailer, and on two of our issues on the unit", async () => {
    expect((await setup({ units: ["UN07", "UN08"] }).run())).toMatchObject({ kind: "refused", reason: expect.stringMatching(/^unit_ambiguous/) });
    const { fp, run } = setup();
    const ours = { unit: "UN07", name: "x", description: fleetpalIssueMarker(CASE), priority: "LOW", component: "cmpLamp", reason_for_repair: null, complaint: null, reported: "x", status: "OPEN", reason_closed: "", created: "x", updated: "x", url: "" };
    fp.issues.push({ ...ours, id: "IS1" }, { ...ours, id: "IS2" });
    expect(await run()).toMatchObject({ kind: "refused", reason: expect.stringMatching(/^issue_ambiguous/) });
  });

  it("a case that already records a different issue is unconfirmed, never a second record", async () => {
    const { store, run } = setup();
    await store.port.record(ORG, "88888888-8888-4888-8888-888888888888", CASE, "ISOTHER");
    store.set({ version: PLANNED });
    expect((await run()).kind).toBe("unconfirmed");
  });
});

describe("⚠ every DB read is org-scoped — the service role bypasses RLS", () => {
  it("reads the unit, the approver's role and the org's switches for this org only, and the case through the port for this org", async () => {
    const { rec, store, run } = setup();
    await run();
    expectOrgScoped(rec, ORG);
    expect(new Set(store.reads)).toEqual(new Set([ORG]));
  });
});
