import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { countOpenByColour } from "./colourCounts.js";

/** Open cases per category and colour for the Operations page (ORC-R2, asked by lane R): the desk's rows, the desk's rule. */
const ORG = "00000000-0000-4000-8000-0000000000a1";
const NOW = Date.parse("2026-12-03T15:00:00Z");
const RUN = "00000000-0000-4000-8000-0000000000e1";

const row = (id: string, over: Record<string, unknown>) => ({
  id, rule_key: "r", category: "maintenance", severity: "normal", subject_kind: "truck", subject_samsara_id: "s1", subject_name: null,
  driver_samsara_id: null, driver_name: null, status: "open", outcome: null, warning_count: 1, active_count: 1,
  first_at: "2026-12-03T10:00:00Z", last_at: "2026-12-03T10:00:00Z", contacted_at: null, closed_at: null, assignee_id: null, version: 1,
  due_at: null, snoozed_until: null, snoozed_at: null, snooze_reason: null, outcome_code: null,
  source_kind: null, source_id: null, run_id: null, escalation_level: 0, escalated_at: null, closed_by_policy: null, ...over,
});

function world() {
  return createSupabaseRecorder({
    tables: {
      follow_ups: [
        row("f1", { severity: "urgent" }), // critical → red
        row("f2", {}), // waiting → yellow
        row("f3", { category: "idling", run_id: RUN }), // its run held on stale facts → gray
        row("f4", { category: "safety", due_at: "2026-12-03T12:00:00Z" }), // past due → red
      ],
      ops_playbook_runs: [{ id: RUN, created_at: "2026-12-03T09:00:00Z", playbook_key: "idling", state: "held", outcome: null, reason: "stale_fact idleMinutes", updated_at: "2026-12-03T09:30:00Z" }],
      ops_playbook_steps: [],
    },
  });
}

describe("countOpenByColour (ORC-R2, D-ORC9)", () => {
  it("colours each open case by the desk's rule, every category present", async () => {
    const out = await countOpenByColour(world().client, ORG, NOW);
    expect(out.maintenance).toEqual({ green: 0, yellow: 1, red: 1, gray: 0 });
    expect(out.idling).toEqual({ green: 0, yellow: 0, red: 0, gray: 1 });
    expect(out.safety).toEqual({ green: 0, yellow: 0, red: 1, gray: 0 });
    expect(out.route).toEqual({ green: 0, yellow: 0, red: 0, gray: 0 });
  });

  it("reads only open cases, and every read names its org", async () => {
    const rec = world();
    await countOpenByColour(rec.client, ORG, NOW);
    expectOrgScoped(rec, ORG);
    const list = rec.forTable("follow_ups")[0]!;
    expect(list.ops.some((o) => o.method === "neq" && o.args[0] === "status" && o.args[1] === "closed")).toBe(true);
  });
});
