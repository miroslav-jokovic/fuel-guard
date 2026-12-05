import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readWorkerWeeks } from "./weekReads.js";
import { WEEK_FIGURES, WEEK_FROM as FROM, WEEK_TO as TO, called, eqOf, weekTables } from "./weekReads.fixture.js";

/**
 * ORC-R5's proof (plan §8: "figures equal the step records"): D-ORC58's six figures, counted from a week of runs and
 * steps laid out so that every rule in weekReads.ts's header has a row that passes it and a row that fails it
 * (`weekReads.fixture.ts`, which the Automations row's test reads too).
 */
const ORG = "00000000-0000-4000-8000-0000000000a1";

function world() {
  return createSupabaseRecorder({ tables: { ops_playbook_settings: [{ playbook_key: "idling", mode: "watch" }], ...weekTables() } });
}

describe("readWorkerWeeks (ORC-R5, D-ORC58)", () => {
  it("counts each figure from the runs and steps, and nothing else", async () => {
    const out = await readWorkerWeeks(world().client, ORG, ["idling"], FROM, TO);
    expect(out.get("idling")).toEqual({ mode: "watch", ...WEEK_FIGURES });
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
