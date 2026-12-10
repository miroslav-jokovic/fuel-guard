import { caseColour, opsRunTimelineSchema, type CaseColourCase } from "@silvicom/shared";
import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { readLatestRunsBySubject, readPlaybookEscalation, readRunTimeline, readRunsForCases } from "./readers.js";

const ORG = "00000000-0000-4000-8000-0000000000a1";
const R1 = "00000000-0000-4000-8000-0000000000e1";
const R2 = "00000000-0000-4000-8000-0000000000e2";
const R3 = "00000000-0000-4000-8000-0000000000e3";

const run = (id: string, over: Record<string, unknown> = {}) => ({
  id, created_at: "2026-12-03T14:00:00Z", playbook_key: "idling", state: "waiting", outcome: null, reason: null, updated_at: "2026-12-03T14:20:00Z", ...over,
});
const wait = (runId: string, dueAt: string, at: string) => ({ run_id: runId, detail: { playbook: "idling", dueAt }, created_at: at });
const filter = (q: RecordedQuery, col: string) => q.filters().find((f) => f.col === col)?.val;

describe("ops readers (ORC-K4a) — what the desk asks of the engine", () => {
  it("every read names its org", async () => {
    const rec = createSupabaseRecorder({ tables: { ops_playbook_runs: [run(R1)], ops_playbook_steps: [] } });
    await readRunsForCases(rec.client, ORG, [R1]);
    await readRunTimeline(rec.client, ORG, R1);
    await readPlaybookEscalation(rec.client, ORG, "idling");
    expect(rec.queries.map((q) => q.table).sort()).toEqual(["ops_playbook_runs", "ops_playbook_runs", "ops_playbook_settings", "ops_playbook_steps", "ops_playbook_steps"]);
    expectOrgScoped(rec, ORG);
  });

  it("step reads are bounded by the run's month: the timeline names its run_created_at, the case read the oldest run's", async () => {
    const rec = createSupabaseRecorder({
      tables: { ops_playbook_runs: [run(R1, { created_at: "2026-11-30T23:00:00Z" }), run(R2)], ops_playbook_steps: [] },
    });
    await readRunsForCases(rec.client, ORG, [R1, R2]);
    const caseSteps = rec.forTable("ops_playbook_steps")[0]!;
    expect(caseSteps.ops).toContainEqual({ method: "gte", args: ["run_created_at", "2026-11-30T23:00:00Z"] });
    expect(filter(caseSteps, "kind")).toBe("wait");

    rec.reset();
    await readRunTimeline(rec.client, ORG, R1);
    expect(filter(rec.forTable("ops_playbook_steps")[0]!, "run_created_at")).toBe("2026-11-30T23:00:00Z");
  });

  it("a case's run: the latest wait is its recheck, and the problem is still there once the runner looked after it", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        ops_playbook_runs: [
          // Texted at 14:20, recheck due 14:35, re-claimed at 14:36 and still open: the problem is still there.
          run(R1, { updated_at: "2026-12-03T14:36:00Z" }),
          // Texted again at 14:50 (a newer wait, due 15:05) and not yet looked at: waiting.
          run(R2, { updated_at: "2026-12-03T14:50:01Z" }),
          // Resolved by its recheck.
          run(R3, { state: "resolved", outcome: "fixed", updated_at: "2026-12-03T14:36:00Z" }),
        ],
        ops_playbook_steps: [
          wait(R1, "2026-12-03T14:35:00Z", "2026-12-03T14:20:00Z"),
          wait(R2, "2026-12-03T14:35:00Z", "2026-12-03T14:20:00Z"),
          wait(R2, "2026-12-03T15:05:00Z", "2026-12-03T14:50:00Z"),
          wait(R3, "2026-12-03T14:35:00Z", "2026-12-03T14:20:00Z"),
        ],
      },
    });
    const runs = await readRunsForCases(rec.client, ORG, [R1, R2, R3, R1]);
    expect(runs.get(R1)).toEqual({ state: "waiting", outcome: null, recheckDueAt: "2026-12-03T14:35:00Z", stillPresent: true, playbookKey: "idling", reason: null, vehicleId: null });
    expect(runs.get(R2)).toMatchObject({ recheckDueAt: "2026-12-03T15:05:00Z", stillPresent: null });
    expect(runs.get(R3)).toMatchObject({ state: "resolved", outcome: "fixed", stillPresent: false });

    // What the desk draws from it (D-ORC9): RED past the recheck, YELLOW while the next one is pending, GREEN fixed.
    const open: CaseColourCase = { status: "new", outcome: null, severity: "normal", dueAt: null, escalationLevel: 0, snoozed: false };
    const at = Date.parse("2026-12-03T14:40:00Z");
    expect(caseColour(open, runs.get(R1)!, at)).toEqual({ colour: "red", reason: "recheck_failed" });
    expect(caseColour(open, runs.get(R2)!, at)).toEqual({ colour: "yellow", reason: "waiting" });
    expect(caseColour(open, runs.get(R3)!, at)).toEqual({ colour: "green", reason: "recheck_fixed" });
  });

  it("a run that never acted has no recheck; a run mid-recheck has not seen anything yet; an ended run says why", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        ops_playbook_runs: [
          run(R1, { updated_at: "2026-12-03T15:00:00Z" }), // re-check holds only ("counting"): no wait step
          run(R2, { state: "running", updated_at: "2026-12-03T14:36:00Z" }),
          run(R3, { state: "held", reason: "attempts_exhausted", updated_at: "2026-12-03T16:00:00Z" }),
        ],
        ops_playbook_steps: [wait(R2, "2026-12-03T14:35:00Z", "2026-12-03T14:20:00Z")],
      },
    });
    const runs = await readRunsForCases(rec.client, ORG, [R1, R2, R3]);
    expect(runs.get(R1)).toMatchObject({ recheckDueAt: null, stillPresent: null });
    expect(runs.get(R2)).toMatchObject({ recheckDueAt: "2026-12-03T14:35:00Z", stillPresent: null });
    expect(runs.get(R3)).toMatchObject({ state: "held", reason: "attempts_exhausted", stillPresent: null });
  });

  it("no run ids reads nothing; a run another org owns is absent; ids are read 200 at a time", async () => {
    const empty = createSupabaseRecorder();
    expect((await readRunsForCases(empty.client, ORG, [])).size).toBe(0);
    expect(empty.queries).toEqual([]);

    const none = createSupabaseRecorder({ tables: { ops_playbook_runs: [] } });
    expect((await readRunsForCases(none.client, ORG, [R1])).size).toBe(0);
    expect(none.forTable("ops_playbook_steps")).toEqual([]);

    const ids = Array.from({ length: 450 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const many = createSupabaseRecorder({ tables: { ops_playbook_runs: [] } });
    await readRunsForCases(many.client, ORG, ids);
    expect(many.forTable("ops_playbook_runs").map((q) => (filter(q, "id") as string[]).length)).toEqual([200, 200, 50]);
    expectOrgScoped(many, ORG);
  });

  it("a timeline is the run's steps oldest first, with only the detail a screen may show", async () => {
    const step = (id: string, over: Record<string, unknown>) => ({
      id, kind: "verify", outcome: "done", hold_reason: null, step_key: "verify", attempt: 1, mode: null, principal: "policy:idling", action_id: null, detail: { playbook: "idling" }, created_at: "2026-12-03T14:00:00Z", ...over,
    });
    const rec = createSupabaseRecorder({
      tables: {
        ops_playbook_runs: [{ id: R1, created_at: "2026-12-03T14:00:00Z", playbook_key: "idling", playbook_version: 1, state: "waiting", outcome: null, reason: null, due_at: "2026-12-03T14:35:00Z", ended_at: null }],
        // Read newest first (the cap keeps the latest), returned oldest first.
        ops_playbook_steps: [
          step("s3", { kind: "wait", step_key: "wait", detail: { playbook: "idling", dueAt: "2026-12-03T14:35:00Z" }, created_at: "2026-12-03T14:20:02Z" }),
          step("s2", { kind: "act", outcome: "would_act", step_key: "first", mode: "watch", detail: { playbook: "idling", capability: "messaging.message_driver", driverId: "d1", phone: "+15555550100" }, created_at: "2026-12-03T14:20:01Z" }),
          step("s1", { outcome: "held", hold_reason: "counting", detail: { playbook: "idling", recheckAt: "2026-12-03T14:01:00Z", n: 3 }, created_at: "2026-12-03T14:00:00Z" }),
        ],
      },
    });
    const t = await readRunTimeline(rec.client, ORG, R1);
    expect(opsRunTimelineSchema.parse(t)).toEqual(t);
    expect(t!.run).toMatchObject({ id: R1, playbookKey: "idling", state: "waiting", dueAt: "2026-12-03T14:35:00Z" });
    expect(t!.truncated).toBe(false);
    expect(t!.steps.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
    expect(t!.steps[0]).toMatchObject({ outcome: "held", holdReason: "counting", detail: { recheckAt: "2026-12-03T14:01:00Z" } });
    // The driver id and anything a later writer adds (a phone here) never reach a screen.
    expect(t!.steps[1]).toEqual({
      id: "s2", kind: "act", outcome: "would_act", holdReason: null, stepKey: "first", attempt: 1, mode: "watch", principal: "policy:idling", actionId: null, createdAt: "2026-12-03T14:20:01Z",
      detail: { capability: "messaging.message_driver" }, worker: null,
    });
    expect(rec.forTable("ops_playbook_steps")[0]!.ops).toContainEqual({ method: "order", args: ["created_at", { ascending: false }] });
  });

  it("an AI worker's decide step reaches the desk as its typed record, never its fact ids (ORC-C5)", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        ops_playbook_runs: [{ id: R1, created_at: "2026-12-03T14:00:00Z", playbook_key: "idling", playbook_version: 3, state: "held", outcome: null, reason: "worker_escalated", due_at: "2026-12-03T14:30:00Z", ended_at: null }],
        ops_playbook_steps: [
          {
            id: "w1", kind: "decide", outcome: "done", hold_reason: null, step_key: "decide", attempt: 1, mode: "watch", principal: "policy:idling", action_id: null, created_at: "2026-12-03T14:30:00Z",
            detail: { playbook: "idling", decision: { outcome: "legit", reason: "stated_mechanical_reason", factIds: ["vehicle_now#1"], summary: "APU is down." } },
          },
        ],
      },
    });
    const t = await readRunTimeline(rec.client, ORG, R1);
    expect(opsRunTimelineSchema.parse(t)).toEqual(t);
    expect(t!.steps[0]!.worker).toMatchObject({ factCount: 1, decision: { outcome: "legit", reason: "stated_mechanical_reason", summary: "APU is down." } });
    expect(JSON.stringify(t)).not.toContain("vehicle_now#1");
    expectOrgScoped(rec, ORG);
  });

  it("a timeline past its cap keeps the latest steps and says it is cut; a run this org does not own is null", async () => {
    const steps = Array.from({ length: 501 }, (_, i) => ({
      id: `s${500 - i}`, kind: "verify", outcome: "held", hold_reason: "counting", step_key: "verify", attempt: 500 - i, mode: null, principal: "policy:idling", action_id: null, detail: null, created_at: new Date(Date.parse("2026-12-03T14:00:00Z") + (500 - i) * 60_000).toISOString(),
    }));
    const rec = createSupabaseRecorder({
      tables: {
        ops_playbook_runs: [{ id: R1, created_at: "2026-12-03T14:00:00Z", playbook_key: "idling", playbook_version: 1, state: "waiting", outcome: null, reason: null, due_at: "2026-12-04T00:00:00Z", ended_at: null }],
        ops_playbook_steps: steps,
      },
    });
    const t = await readRunTimeline(rec.client, ORG, R1);
    expect(t!.truncated).toBe(true);
    expect(t!.steps).toHaveLength(500);
    expect(t!.steps[0]!.id).toBe("s1");
    expect(t!.steps.at(-1)!.id).toBe("s500");

    const other = createSupabaseRecorder({ tables: { ops_playbook_runs: [] } });
    expect(await readRunTimeline(other.client, ORG, R1)).toBeNull();
    expect(other.forTable("ops_playbook_steps")).toEqual([]);
  });

  it("escalation minutes: the owner's row, or null when the declared ladder applies", async () => {
    const own = createSupabaseRecorder({ tables: { ops_playbook_settings: [{ escalation_minutes: [30, 90] }] } });
    expect(await readPlaybookEscalation(own.client, ORG, "tires")).toEqual([30, 90]);
    expect(filter(own.forTable("ops_playbook_settings")[0]!, "playbook_key")).toBe("tires");

    expect(await readPlaybookEscalation(createSupabaseRecorder({ tables: { ops_playbook_settings: [{ escalation_minutes: null }] } }).client, ORG, "tires")).toBeNull();
    expect(await readPlaybookEscalation(createSupabaseRecorder({ tables: { ops_playbook_settings: [] } }).client, ORG, "tires")).toBeNull();
  });

  it("a read that errors throws, never an empty answer that would colour a case from the case alone", async () => {
    const rec = createSupabaseRecorder({ tables: { ops_playbook_runs: { data: null, error: { message: "boom" } } } });
    await expect(readRunsForCases(rec.client, ORG, [R1])).rejects.toThrow(/runs for cases failed: boom/);
  });
});

describe("readLatestRunsBySubject (D-RW66, lane W's \"Stuck — not in FleetPal\" group)", () => {
  const O1 = "00000000-0000-4000-8000-0000000000b1";
  const O2 = "00000000-0000-4000-8000-0000000000b2";
  const row = (id: string, subject: string, createdAt: string, over: Record<string, unknown> = {}) =>
    ({ id, subject_id: subject, created_at: createdAt, state: "held", reason: "attempts_exhausted", updated_at: createdAt, ...over });

  it("answers the newest run per subject, org-scoped and filtered to the playbook and subject kind", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        ops_playbook_runs: [
          row(R1, O1, "2026-12-10T09:00:00Z", { state: "resolved", reason: null }),
          row(R2, O1, "2026-12-10T08:00:00Z"),
          row(R3, O2, "2026-12-09T08:00:00Z", { reason: "store_refused: no_store", updated_at: "2026-12-09T09:00:00Z" }),
        ],
      },
    });
    const got = await readLatestRunsBySubject(rec.client, ORG, "repair_work_orders", "repair_work_order", [O1, O2, O1]);
    expect(got.get(O1)).toEqual({ runId: R1, state: "resolved", reason: null, updatedAt: "2026-12-10T09:00:00.000Z" });
    expect(got.get(O2)).toEqual({ runId: R3, state: "held", reason: "store_refused: no_store", updatedAt: "2026-12-09T09:00:00.000Z" });
    const q = rec.forTable("ops_playbook_runs")[0]!;
    expect(filter(q, "playbook_key")).toBe("repair_work_orders");
    expect(filter(q, "subject_kind")).toBe("repair_work_order");
    expect(filter(q, "subject_id")).toEqual([O1, O2]);
    expectOrgScoped(rec, ORG);
  });

  it("a subject with no run is absent, and no subjects reads nothing", async () => {
    const rec = createSupabaseRecorder({ tables: { ops_playbook_runs: [] } });
    expect((await readLatestRunsBySubject(rec.client, ORG, "repair_work_orders", "repair_work_order", [R1])).size).toBe(0);
    const none = createSupabaseRecorder({ tables: { ops_playbook_runs: [] } });
    await readLatestRunsBySubject(none.client, ORG, "repair_work_orders", "repair_work_order", []);
    expect(none.queries).toEqual([]);
  });
});
