import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { openOrAttachCase, type PlaybookSignal } from "./cases.js";

/**
 * D-ORC8 (OPERATIONS-ORCHESTRATOR-PLAN): one open case per problem; a new signal attaches; a playbook re-opens
 * only its own close inside the rule's window; a person's close is never undone — a new case opens instead.
 */
const ORG = "00000000-0000-4000-8000-0000000000aa";
const CASE = "00000000-0000-4000-8000-0000000000c1";
const NOW = Date.parse("2026-12-02T18:00:00Z");
const signal = (o: Partial<PlaybookSignal> = {}): PlaybookSignal => ({
  orgId: ORG, ruleKey: "play:low_fuel", policy: "policy:low_fuel", category: "maintenance", severity: "normal",
  subjectKind: "truck", subjectKey: "s-v", subjectName: "847",
  source: { kind: "tpms_episode", id: "00000000-0000-4000-8000-0000000000e1" }, runId: "00000000-0000-4000-8000-0000000000a9",
  at: "2026-12-02T17:55:00Z", windowDays: 3, ...o,
});

const isOpenRead = (q: RecordedQuery) => !q.write && q.ops.some((o) => o.method === "neq" && o.args[0] === "status");
const isClosedRead = (q: RecordedQuery) => !q.write && q.filters().some((f) => f.col === "status" && f.val === "closed");

/** A follow_ups fake: `open` is the open case (or a queue of answers), `closed` the newest close. */
function fake(o: {
  open?: (Record<string, unknown> | null)[];
  closed?: Record<string, unknown> | null;
  insertError?: unknown;
  rpc?: (fn: string, args: unknown) => unknown;
}) {
  const opens = [...(o.open ?? [null])];
  return createSupabaseRecorder({
    tables: {
      follow_ups: (q) => {
        if (q.write?.method === "insert") return o.insertError ? { error: o.insertError } : { data: [{ id: "new-case" }] };
        if (q.write) return { data: [] };
        if (isOpenRead(q)) {
          const next = opens.length > 1 ? opens.shift() : opens[0];
          return { data: next ? [next] : [] };
        }
        if (isClosedRead(q)) return { data: o.closed ? [o.closed] : [] };
        return { data: [] };
      },
    },
    rpc: o.rpc ?? (() => ({ follow_up_id: CASE, changed: true })),
  });
}
const openCase = { id: CASE, severity: "high", warning_count: 2, last_at: "2026-12-02T17:00:00Z", version: 4, run_id: null };
const updates = (rec: ReturnType<typeof fake>) => rec.forTable("follow_ups").filter((q) => q.write?.method === "update").map((q) => q.write!.payload as Record<string, unknown>);
const inserts = (rec: ReturnType<typeof fake>) => rec.forTable("follow_ups").filter((q) => q.write?.method === "insert").map((q) => q.write!.payload as Record<string, unknown>);

describe("openOrAttachCase — D-ORC8", () => {
  it("attaches a new signal to the open case: count up, last time moves, severity only rises", async () => {
    const rec = fake({ open: [openCase] });
    expect(await openOrAttachCase(rec.client, signal({ severity: "urgent" }), NOW)).toEqual({ caseId: CASE, how: "attached" });
    expect(updates(rec)[0]).toMatchObject({ warning_count: 3, last_at: "2026-12-02T17:55:00.000Z", severity: "urgent" });
    expect(inserts(rec)).toHaveLength(0);
    expectOrgScoped(rec, ORG);
  });

  it("never lowers the severity of the case it attaches to", async () => {
    const rec = fake({ open: [openCase] });
    await openOrAttachCase(rec.client, signal({ severity: "normal" }), NOW);
    expect(updates(rec)[0]!.severity).toBe("high");
  });

  it("the same run's signal replayed is not counted twice; a later signal of that run, or another run's, attaches (ORC-C4)", async () => {
    const RUN = "00000000-0000-4000-8000-0000000000a9";
    const mine = { ...openCase, run_id: RUN, last_at: "2026-12-02T17:55:00Z" };
    const replay = fake({ open: [mine] });
    expect(await openOrAttachCase(replay.client, signal(), NOW)).toEqual({ caseId: CASE, how: "attached" });
    expect(updates(replay)).toHaveLength(0);
    const later = fake({ open: [mine] });
    await openOrAttachCase(later.client, signal({ at: "2026-12-02T17:58:00Z" }), NOW);
    expect(updates(later)[0]).toMatchObject({ warning_count: 3 });
    const other = fake({ open: [mine] });
    await openOrAttachCase(other.client, signal({ runId: "00000000-0000-4000-8000-0000000000b9" }), NOW);
    expect(updates(other)).toHaveLength(1);
  });

  it("opens a new case with its signal and run when nothing is open or closed", async () => {
    const rec = fake({});
    expect(await openOrAttachCase(rec.client, signal(), NOW)).toEqual({ caseId: "new-case", how: "opened" });
    expect(inserts(rec)[0]).toMatchObject({
      org_id: ORG, rule_key: "play:low_fuel", subject_kind: "truck", subject_samsara_id: "s-v", status: "new", warning_count: 1,
      source_kind: "tpms_episode", source_id: "00000000-0000-4000-8000-0000000000e1",
    });
    expect(rec.rpcs()).toHaveLength(0);
    expectOrgScoped(rec, ORG);
  });

  it("opens a NEW case when a person closed the last one — a person's close is never undone", async () => {
    const rec = fake({ closed: { id: CASE, version: 5, closed_by_policy: null, closed_at: "2026-12-02T12:00:00Z" } });
    expect((await openOrAttachCase(rec.client, signal(), NOW)).how).toBe("opened");
    expect(rec.rpcs()).toHaveLength(0);
  });

  it("re-opens the playbook's own close inside the window, through the policy door, then attaches", async () => {
    const rec = fake({
      open: [null, { ...openCase, warning_count: 1 }],
      closed: { id: CASE, version: 5, closed_by_policy: "policy:low_fuel", closed_at: "2026-12-01T18:00:00Z" },
    });
    expect(await openOrAttachCase(rec.client, signal(), NOW)).toEqual({ caseId: CASE, how: "reopened" });
    expect(rec.rpcs()).toEqual([{
      fn: "act_on_follow_up_as_policy",
      args: { p_org_id: ORG, p_follow_up_id: CASE, p_policy: "policy:low_fuel", p_action: "reopened", p_expected_version: 5, p_reopen_window_days: 3 },
    }]);
    expect(updates(rec)[0]).toMatchObject({ warning_count: 2 });
    expect(inserts(rec)).toHaveLength(0);
  });

  it("opens a new case when the playbook's close is older than the rule's window", async () => {
    const rec = fake({ closed: { id: CASE, version: 5, closed_by_policy: "policy:low_fuel", closed_at: "2026-11-28T18:00:00Z" } });
    expect((await openOrAttachCase(rec.client, signal(), NOW)).how).toBe("opened");
    expect(rec.rpcs()).toHaveLength(0);
  });

  it("attaches to the case another runner opened first (the unique index's 23505)", async () => {
    const rec = fake({ open: [null, openCase], insertError: { code: "23505", message: "duplicate key" } });
    expect(await openOrAttachCase(rec.client, signal(), NOW)).toEqual({ caseId: CASE, how: "attached" });
  });

  it("reads again when the database refuses the re-open (WD018), and does not throw", async () => {
    const rec = fake({
      open: [null, openCase],
      closed: { id: CASE, version: 5, closed_by_policy: "policy:low_fuel", closed_at: "2026-12-02T12:00:00Z" },
      rpc: () => ({ error: { code: "WD018", message: "policy_refused" } }),
    });
    expect(await openOrAttachCase(rec.client, signal(), NOW)).toEqual({ caseId: CASE, how: "attached" });
  });

  it("throws on any other database error", async () => {
    const rec = fake({ insertError: { code: "23514", message: "check" } });
    await expect(openOrAttachCase(rec.client, signal(), NOW)).rejects.toThrow(/follow_ups open/);
  });
});
