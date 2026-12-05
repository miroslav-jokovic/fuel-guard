// A week of D-ORC58 records (ORC-R5): runs and steps laid out so that every rule in weekReads.ts's header has a row
// that passes it and a row that fails it, and the figures they must count to, by hand. Shared by the reader's test
// ("counts each figure from the runs and steps, and nothing else") and the Automations row's ("each Automations row's
// last seven days equal the step records, through the briefing email's own reader (ORC-R5b, D-ORC58)"), so the
// email's figures and the card's are held to the SAME records and the SAME hand count.
import type { RecordedQuery, RecorderFixture } from "../../testing/supabaseRecorder.js";

/** The carrier's week the records sit in: 11/25–12/01 in Chicago, as instants. */
export const WEEK_FROM = "2026-11-25T06:00:00.000Z";
export const WEEK_TO = "2026-12-02T06:00:00.000Z";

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

/** What the records above count to (each figure's reason beside it). */
export const WEEK_FIGURES = {
  closedAlone: 3, // r1, r2, r6 — r4 was escalated, r5 waited on a person
  closedLegit: 1, // r3
  escalated: 1, // r7, once; r4's escalation was before the window
  reopened: 1, // r2 (B again 23 h later); F's came after 30 h, A's before its close
  fallbackTurns: 3,
  aiCostMicroUsd: 200_000,
};

export const eqOf = (q: RecordedQuery) => new Map(q.filters().map((f) => [f.col, f.val]));
export const called = (q: RecordedQuery, method: string) => q.ops.filter((o) => o.method === method).map((o) => o.args);

/** The two tables the week is read from, each answering by the filters the read applied. */
export function weekTables(): Record<"ops_playbook_runs" | "ops_playbook_steps", RecorderFixture> {
  return {
    ops_playbook_runs: (q) => (eqOf(q).get("state") === "resolved" ? ENDED : STARTED),
    ops_playbook_steps: (q) => {
      if (called(q, "or").length) return PERSON;
      if (eqOf(q).get("kind") === "fallback") return [{ id: "f1" }, { id: "f2" }, { id: "f3" }];
      return [{ ai: { costMicroUsd: 120_000 } }, { ai: { costMicroUsd: 80_000 } }, { ai: null }];
    },
  };
}
