import { describe, expect, it, vi } from "vitest";
import { ownerFirst, type CaseColourRun, type EffectiveEscalation } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { climbLadders, LADDER_PAGE, rungLine, type LadderDeps, type LadderOwner, type RungAlert } from "./escalation.js";
import type { FollowUpRow } from "./lines.js";

/**
 * D-ORC22 (OPERATIONS-ORCHESTRATOR-PLAN, ORC-C3): a playbook's open case takes its next rung when due — the
 * rung's people are rung, then the rung is written through `act_on_follow_up_as_policy` (0695), once.
 */
const ORG = "00000000-0000-4000-8000-0000000000aa";
const CASE = "00000000-0000-4000-8000-0000000000c1";
const RUN = "00000000-0000-4000-8000-0000000000a9";
const OPENED = "2026-12-03T10:00:00Z";
const at = (min: number) => new Date(Date.parse(OPENED) + min * 60_000);
const LADDER: EffectiveEscalation = { rungs: [{ afterMin: 30, toRole: "fleet_manager" }, { afterMin: 120, toRole: "admin" }], source: "declared", ignored: null };

const row = (o: Partial<FollowUpRow> = {}): FollowUpRow => ({
  id: CASE, rule_key: "play:low_fuel", category: "maintenance", severity: "normal", subject_kind: "truck", subject_samsara_id: "s-765",
  subject_name: "765", driver_samsara_id: null, driver_name: null, status: "new", outcome: null, warning_count: 1, active_count: 1,
  first_at: OPENED, last_at: OPENED, contacted_at: null, closed_at: null, assignee_id: null, version: 3,
  due_at: null, snoozed_until: null, snoozed_at: null, snooze_reason: null, outcome_code: null,
  source_kind: "fuel_exception", source_id: "00000000-0000-4000-8000-0000000000e1", run_id: RUN, escalation_level: 0, escalated_at: null, closed_by_policy: null,
  ...o,
});

function setup(
  o: { rows?: FollowUpRow[]; rpcError?: { code: string; message: string }; ladder?: LadderDeps extends { ladderOf(...a: never[]): Promise<infer L> } ? L : never; runs?: Map<string, CaseColourRun & { vehicleId?: string | null }>; ringFails?: boolean; textNobodyAt?: number[]; owner?: LadderOwner; actions?: Array<{ follow_up_id: string; created_at: string; actor_id: string | null }> } = {},
) {
  const order: string[] = [];
  const rec = createSupabaseRecorder({
    tables: { follow_ups: o.rows ?? [row()], follow_up_actions: (o.actions ?? []).filter((a) => a.actor_id !== null) },
    rpc: (fn) => {
      order.push(`rpc:${fn}`);
      return o.rpcError ? { data: null, error: o.rpcError } : { follow_up_id: CASE, changed: true };
    },
  });
  const rung: RungAlert[] = [];
  const deps: LadderDeps = {
    ladderOf: vi.fn(async () => (o.ladder === undefined ? LADDER : o.ladder)),
    runsOf: vi.fn(async () => o.runs ?? new Map()),
    ownerOf: vi.fn(async () => o.owner ?? { kind: "role" as const, via: "no_owner_rule" }),
    ring: vi.fn(async (_org: string, a: RungAlert) => {
      order.push("ring");
      if (o.ringFails) throw new Error("mail down");
      rung.push(a);
      return { textReachedNobody: (o.textNobodyAt ?? []).includes(a.level) };
    }),
  };
  return { rec, deps, rung, order };
}

describe("climbLadders — D-ORC22", () => {
  it("before the first rung's minutes nothing is rung or written", async () => {
    const s = setup();
    const r = await climbLadders(s.rec.client, ORG, at(29), s.deps);
    expect(r).toMatchObject({ cases: 1, climbed: 0, rang: 0, notYet: { not_due: 1 } });
    expect(s.rec.rpcs()).toHaveLength(0);
  });

  it("at rung 1 it rings the rung's role, then writes the rung through the policy door as the playbook", async () => {
    const s = setup();
    const r = await climbLadders(s.rec.client, ORG, at(30), s.deps);
    expect(r).toMatchObject({ climbed: 1, rang: 1, failed: 0 });
    expect(s.order).toEqual(["ring", "rpc:act_on_follow_up_as_policy"]);
    expect(s.rung).toEqual([{ caseId: CASE, level: 1, toRole: "fleet_manager", severity: "normal", category: "maintenance", line: "Truck 765: low fuel still unresolved after 30 min — escalated to Fleet manager", owner: null }]);
    expect(s.rec.rpcs()[0]!.args).toMatchObject({
      p_org_id: ORG, p_follow_up_id: CASE, p_policy: "policy:low_fuel", p_action: "escalated", p_expected_version: 3, p_escalation_level: 1,
    });
    expect(String((s.rec.rpcs()[0]!.args as Record<string, unknown>).p_note)).toContain("Rung 1 of 2: Fleet manager");
  });

  it("a rung whose text reached nobody climbs to the next rung in the same tick, never silently (Q-ORC21)", async () => {
    const s = setup({ rows: [row({ severity: "urgent" })], textNobodyAt: [1] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = await climbLadders(s.rec.client, ORG, at(30), s.deps);
    expect(r).toMatchObject({ climbed: 2, rang: 2, pulled: 1, failed: 0 });
    expect(s.rung.map((a) => [a.level, a.toRole])).toEqual([[1, "fleet_manager"], [2, "admin"]]);
    // Each rung is its own write, from the version the one before it left.
    expect(s.rec.rpcs().map((c) => (c.args as Record<string, unknown>).p_expected_version)).toEqual([3, 4]);
    expect(String((s.rec.rpcs()[1]!.args as Record<string, unknown>).p_note)).toContain("Taken at once: the rung below texted nobody.");
    expect(warn.mock.calls.some((c) => String(c[0]).includes("texted nobody"))).toBe(true);
    warn.mockRestore();
  });

  it("at the top of the ladder a text that reached nobody is said in the log; a rung whose text reached somebody waits its minutes", async () => {
    const top = setup({ rows: [row({ severity: "urgent", escalation_level: 1, version: 4 })], textNobodyAt: [2] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await climbLadders(top.rec.client, ORG, at(120), top.deps)).toMatchObject({ climbed: 1, pulled: 0 });
    expect(warn.mock.calls.some((c) => String(c[0]).includes("top of its ladder"))).toBe(true);
    warn.mockRestore();

    const reached = setup({ rows: [row({ severity: "urgent" })] });
    expect(await climbLadders(reached.rec.client, ORG, at(30), reached.deps)).toMatchObject({ climbed: 1, pulled: 0 });
    expect(reached.rung.map((a) => a.level)).toEqual([1]);
  });

  it("a rung already taken is not taken again: the next tick on the same case does nothing until rung 2 is due", async () => {
    const s = setup({ rows: [row({ escalation_level: 1, escalated_at: at(30).toISOString(), version: 4 })] });
    expect(await climbLadders(s.rec.client, ORG, at(60), s.deps)).toMatchObject({ climbed: 0, notYet: { not_due: 1 } });
    const later = await climbLadders(s.rec.client, ORG, at(120), s.deps);
    expect(later).toMatchObject({ climbed: 1 });
    expect(s.rung[0]).toMatchObject({ level: 2, toRole: "admin", line: "Truck 765: low fuel still unresolved after 2 h — escalated to Admin" });
  });

  it("a ring that fails leaves the rung unwritten, so the next tick rings and writes it", async () => {
    const s = setup({ ringFails: true });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await climbLadders(s.rec.client, ORG, at(45), s.deps)).toMatchObject({ climbed: 0, failed: 1 });
    expect(s.rec.rpcs()).toHaveLength(0);
    log.mockRestore();
  });

  it("a person who acted meanwhile (WD013) or set it aside (WD018) is not overridden; the refusal is counted and logged", async () => {
    for (const code of ["WD013", "WD018"]) {
      const s = setup({ rpcError: { code, message: "refused" } });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(await climbLadders(s.rec.client, ORG, at(45), s.deps)).toMatchObject({ climbed: 0, failed: 1 });
      expect(warn.mock.calls[0]![0]).toContain(code);
      warn.mockRestore();
    }
  });

  it("a case its run settled — fixed by the recheck, or held on the data — does not climb", async () => {
    const runs = new Map<string, CaseColourRun>([[RUN, { state: "held", outcome: null, recheckDueAt: null, stillPresent: null, reason: "missing_fact: position" }]]);
    const s = setup({ runs });
    expect(await climbLadders(s.rec.client, ORG, at(500), s.deps)).toMatchObject({ climbed: 0, notYet: { settled: 1 } });
    expect(s.deps.runsOf).toHaveBeenCalledWith(ORG, [RUN]);
  });

  it("a case a person set aside does not climb (D-ORC10)", async () => {
    const s = setup({ rows: [row({ snoozed_until: at(600).toISOString(), snoozed_at: at(1).toISOString() })] });
    expect(await climbLadders(s.rec.client, ORG, at(500), s.deps)).toMatchObject({ climbed: 0, notYet: { snoozed: 1 } });
  });

  it("a playbook with no ladder here does not climb, and says so once for all its cases", async () => {
    const s = setup({ ladder: null, rows: [row(), row({ id: "00000000-0000-4000-8000-0000000000c2" })] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await climbLadders(s.rec.client, ORG, at(500), s.deps)).toMatchObject({ climbed: 0, notYet: { no_ladder: 2 } });
    expect(s.deps.ladderOf).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("reads only the org's open playbook cases", async () => {
    const s = setup();
    await climbLadders(s.rec.client, ORG, at(45), s.deps);
    expectOrgScoped(s.rec, ORG);
    const q = s.rec.forTable("follow_ups")[0]!;
    expect(q.ops.some((op) => op.method === "neq" && op.args[0] === "status" && op.args[1] === "closed")).toBe(true);
    expect(q.ops.some((op) => op.method === "like" && op.args[0] === "rule_key" && op.args[1] === "play:%")).toBe(true);
  });
  it("reads every open case, page by page, oldest problem first — never a silent first 500 (2026-12-03)", async () => {
    const full = Array.from({ length: LADDER_PAGE }, (_, i) => row({ id: `p0-${i}` }));
    const s = setup();
    const rec = createSupabaseRecorder({ tables: { follow_ups: { pages: [full, [row({ id: "p1-0" })]] } }, rpc: () => ({ follow_up_id: CASE, changed: true }) });
    const r = await climbLadders(rec.client, ORG, at(29), s.deps);
    expect(r.cases).toBe(LADDER_PAGE + 1);
    const reads = rec.forTable("follow_ups");
    expect(reads).toHaveLength(2);
    expect(reads.map((q) => q.ops.find((op) => op.method === "range")!.args)).toEqual([[0, LADDER_PAGE - 1], [LADDER_PAGE, 2 * LADDER_PAGE - 1]]);
    expect(reads[0]!.ops.filter((op) => op.method === "order").map((op) => op.args[0])).toEqual(["first_at", "id"]);
    expect(reads[0]!.ops.find((op) => op.method === "order")!.args[1]).toEqual({ ascending: true });
    expectOrgScoped(rec, ORG);
  });
});

describe("climbLadders — the truck's own dispatcher first, then the role (D-ORC117)", () => {
  const IDLING = { rungs: ownerFirst([{ afterMin: 30, toRole: "dispatcher" }]), source: "declared" as const, ignored: null };
  const idle = (o: Partial<FollowUpRow> = {}) => row({ rule_key: "play:idling", category: "idling", ...o });
  const RUNS = new Map([[RUN, { state: "waiting" as const, outcome: null, recheckDueAt: null, stillPresent: null, vehicleId: "v-765" }]]);
  const note = (s: ReturnType<typeof setup>, i = 0) => String((s.rec.rpcs()[i]!.args as Record<string, unknown>).p_note);

  it("at the first rung's minutes it tells the truck's own dispatcher only, asked with the run's truck", async () => {
    const s = setup({ rows: [idle()], ladder: IDLING, runs: RUNS, owner: { kind: "user", userId: "disp-7" } });
    const r = await climbLadders(s.rec.client, ORG, at(30), s.deps);
    expect(r).toMatchObject({ climbed: 1, rang: 1 });
    expect(s.deps.ownerOf).toHaveBeenCalledWith(ORG, "idling", RUNS.get(RUN));
    expect(s.rung).toEqual([expect.objectContaining({ level: 1, owner: "disp-7", line: "Truck 765: idling still unresolved after 30 min — escalated to the truck's dispatcher" })]);
    expect(note(s)).toBe("Rung 1 of 2: the truck's own dispatcher only, 30 minutes after it was first seen.");
  });

  it("with no own dispatcher to tell it rings nobody on that rung and tells the role at once, saying why", async () => {
    const s = setup({ rows: [idle()], ladder: IDLING, runs: RUNS, owner: { kind: "role", via: "login_idle" } });
    const r = await climbLadders(s.rec.client, ORG, at(30), s.deps);
    expect(r).toMatchObject({ climbed: 2, rang: 1 });
    expect(s.rung).toEqual([expect.objectContaining({ level: 2, toRole: "dispatcher", owner: null })]);
    expect(note(s, 0)).toBe("Rung 1 of 2: the truck's own dispatcher — there is none to tell (their 360 login has not signed in for 14 days), so the role is told at once.");
    expect(note(s, 1)).toBe("Rung 2 of 2: Dispatcher, at once.");
  });

  it("widens to the role the rung's minutes after the dispatcher was told, when nobody acted", async () => {
    const told = at(50).toISOString(); // handed over by the worker at minute 50
    const s = setup({ rows: [idle({ escalation_level: 1, escalated_at: told })], ladder: IDLING, runs: RUNS });
    expect((await climbLadders(s.rec.client, ORG, at(79), s.deps)).notYet).toEqual({ not_due: 1 });
    expect(await climbLadders(s.rec.client, ORG, at(80), s.deps)).toMatchObject({ climbed: 1, rang: 1 });
    expect(s.rung).toEqual([expect.objectContaining({ level: 2, toRole: "dispatcher", owner: null })]);
    expect(note(s)).toBe("Rung 2 of 2: Dispatcher, 30 minutes after the truck's dispatcher was told and nobody acted.");
    expect(s.deps.ownerOf).not.toHaveBeenCalled();
  });

  it("does not widen when a person acted after the dispatcher was told — the rung is written, rung to nobody", async () => {
    const told = at(30).toISOString();
    const actions = [
      { follow_up_id: CASE, created_at: at(10).toISOString(), actor_id: "u-early" }, // before the rung: not an answer to it
      { follow_up_id: CASE, created_at: at(41).toISOString(), actor_id: "disp-7" },
    ];
    const s = setup({ rows: [idle({ escalation_level: 1, escalated_at: told })], ladder: IDLING, runs: RUNS, actions });
    expect(await climbLadders(s.rec.client, ORG, at(60), s.deps)).toMatchObject({ climbed: 1, rang: 0 });
    expect(note(s)).toBe("Rung 2 of 2: Dispatcher not told: a person acted on it after the truck's dispatcher was told.");
    const read = s.rec.forTable("follow_up_actions")[0]!;
    expect(read.ops.some((op) => op.method === "not" && op.args[0] === "actor_id")).toBe(true);
    expectOrgScoped(s.rec, ORG);
  });

  it("an action from before the rung is not an answer: it still widens", async () => {
    const s = setup({ rows: [idle({ escalation_level: 1, escalated_at: at(30).toISOString() })], ladder: IDLING, runs: RUNS, actions: [{ follow_up_id: CASE, created_at: at(10).toISOString(), actor_id: "u-early" }] });
    expect(await climbLadders(s.rec.client, ORG, at(60), s.deps)).toMatchObject({ climbed: 1, rang: 1 });
  });
});

describe("rungLine", () => {
  it("names the subject, the playbook, the wait and the role", () => {
    expect(rungLine(row({ subject_kind: "connector", subject_name: "samsara" }), "connector_stale", 15, "admin")).toBe("The samsara feed: connector stale still unresolved after 15 min — escalated to Admin");
  });
});
