import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { readWorkerWeeks } from "./weekReads.js";

/**
 * ORC-R5's proof (plan §8: "figures equal the step records"): D-ORC58's six figures, counted from a week of runs and
 * steps laid out so that every rule in weekReads.ts's header has a row that passes it and a row that fails it.
 */
const ORG = "00000000-0000-4000-8000-0000000000a1";
const FROM = "2026-11-25T06:00:00.000Z";
const TO = "2026-12-02T06:00:00.000Z";

const run = (id: string, subject: string, created: string, outcome: "fixed" | "not_a_problem", ended: string) => ({ id, created_at: created, subject_kind: "vehicle", subject_id: subject, outcome, ended_at: ended });
const ENDED = [
  run("r1", "A", "2026-11-26T08:00:00Z", "fixed", "2026-11-26T09:00:00Z"), // alone
  run("r2", "B", "2026-11-27T08:00:00Z", "fixed", "2026-11-27T10:00:00Z"), // alone, reopened 23 h later
  run("r3", "C", "2026-11-27T11:00:00Z", "not_a_problem", "2026-11-27T12:00:00Z"), // alone, legit
  run("r4", "D", "2026-11-19T08:00:00Z", "fixed", "2026-11-26T12:00:00Z"), // escalated BEFORE the window: not alone
  run("r5", "E", "2026-11-26T13:00:00Z", "fixed", "2026-11-26T15:00:00Z"), // a person confirmed its send: not alone
  run("r6", "F", "2026-11-28T08:00:00Z", "fixed", "2026-11-28T09:00:00Z"), // alone; F's next run is 30 h later
];
const STARTED = [
  { id: "r9", subject_kind: "vehicle", subject_id: "B", created_at: "2026-11-28T09:00:00Z" },
  { id: "r10", subject_kind: "vehicle", subject_id: "F", created_at: "2026-11-29T15:00:00Z" },
  { id: "r11", subject_kind: "vehicle", subject_id: "A", created_at: "2026-11-26T07:00:00Z" }, // before A's close
];
const PERSON = [
  { run_id: "r4", kind: "escalate", created_at: "2026-11-20T08:00:00Z" },
  { run_id: "r5", kind: "act", created_at: "2026-11-26T14:00:00Z" },
  { run_id: "r7", kind: "escalate", created_at: "2026-11-29T08:00:00Z" },
  { run_id: "r7", kind: "escalate", created_at: "2026-11-30T08:00:00Z" }, // the same run again: one escalation
];

const eqOf = (q: RecordedQuery) => new Map(q.filters().map((f) => [f.col, f.val]));
const called = (q: RecordedQuery, method: string) => q.ops.filter((o) => o.method === method).map((o) => o.args);

function world() {
  return createSupabaseRecorder({
    tables: {
      ops_playbook_settings: [{ playbook_key: "idling", mode: "watch" }],
      ops_playbook_runs: (q) => (eqOf(q).get("state") === "resolved" ? ENDED : STARTED),
      ops_playbook_steps: (q) => {
        if (called(q, "or").length) return PERSON;
        if (eqOf(q).get("kind") === "fallback") return [{ id: "f1" }, { id: "f2" }, { id: "f3" }];
        return [{ ai: { costMicroUsd: 120_000 } }, { ai: { costMicroUsd: 80_000 } }, { ai: null }];
      },
    },
  });
}

describe("readWorkerWeeks (ORC-R5, D-ORC58)", () => {
  it("counts each figure from the runs and steps, and nothing else", async () => {
    const out = await readWorkerWeeks(world().client, ORG, ["idling"], FROM, TO);
    expect(out.get("idling")).toEqual({
      mode: "watch",
      closedAlone: 3, // r1, r2, r6 — r4 was escalated, r5 waited on a person
      closedLegit: 1, // r3
      escalated: 1, // r7, once; r4's escalation was before the window
      reopened: 1, // r2 (B again 23 h later); F's came after 30 h, A's before its close
      fallbackTurns: 3,
      aiCostMicroUsd: 200_000,
    });
  });

  it("every read names its org, and every step read names the playbook", async () => {
    const rec = world();
    await readWorkerWeeks(rec.client, ORG, ["idling"], FROM, TO);
    expectOrgScoped(rec, ORG);
    for (const q of rec.forTable("ops_playbook_steps")) expect(eqOf(q).get("detail->>playbook")).toBe("idling");
    for (const q of rec.forTable("ops_playbook_runs")) expect(eqOf(q).get("playbook_key")).toBe("idling");
  });

  it("looks for a person on a closed run back to the oldest such run's start, and for reopens 24 h past the window", async () => {
    const rec = world();
    await readWorkerWeeks(rec.client, ORG, ["idling"], FROM, TO);
    const person = rec.forTable("ops_playbook_steps").find((q) => called(q, "or").length)!;
    expect(called(person, "gte")).toContainEqual(["created_at", "2026-11-19T08:00:00Z"]);
    const started = rec.forTable("ops_playbook_runs").find((q) => !eqOf(q).has("state"))!;
    expect(called(started, "lt")).toContainEqual(["created_at", "2026-12-03T06:00:00.000Z"]);
  });

  it("a playbook nobody saved reads as Watch under no cap", async () => {
    const rec = createSupabaseRecorder({ tables: { ops_playbook_settings: [], ops_playbook_runs: [], ops_playbook_steps: [] } });
    expect((await readWorkerWeeks(rec.client, ORG, ["tires"], FROM, TO)).get("tires")).toEqual({ mode: "watch", closedAlone: 0, closedLegit: 0, escalated: 0, reopened: 0, fallbackTurns: 0, aiCostMicroUsd: 0 });
  });

  it("a failed read fails the figures rather than reading as zero", async () => {
    const rec = createSupabaseRecorder({ tables: { ops_playbook_settings: [], ops_playbook_runs: { data: null, error: { message: "boom" } }, ops_playbook_steps: [] } });
    await expect(readWorkerWeeks(rec.client, ORG, ["idling"], FROM, TO)).rejects.toThrow(/boom/);
  });
});
