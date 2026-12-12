import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";
import { personOutcomeOf, readRepairsShadowComparison, repairsComparisonCounts } from "./shadowReport.js";

// Q12 (orders-v 17): the road worker against what a person did with the same case. Fixtures invented.
const ORG = "00000000-0000-4000-8000-0000000000e1";
const OTHER = "00000000-0000-4000-8000-0000000000e2";
const START = "2026-12-10T06:00:00.000Z";
const END = "2026-12-11T06:00:00.000Z";
const closed = (reason: string) => ({ kind: "closed", payload: { reason } });

describe("personOutcomeOf — what a person did with the case (proposed mapping)", () => {
  it("tow, a shop, the issue approved, repaired, not needed — first match wins; nothing decided is null", () => {
    expect(personOutcomeOf([{ kind: "chosen", payload: {} }, closed("towed_in")])).toBe("tow");
    expect(personOutcomeOf([{ kind: "issue_approved", payload: {} }, { kind: "chosen", payload: {} }])).toBe("shop_now");
    expect(personOutcomeOf([{ kind: "issue_approved", payload: {} }, closed("repaired_in_shop")])).toBe("can_wait");
    expect(personOutcomeOf([closed("repaired_on_road")])).toBe("shop_now");
    expect(personOutcomeOf([closed("duplicate")])).toBe("not_a_repair");
    expect(personOutcomeOf([{ kind: "note", payload: {} }])).toBeNull();
  });
});

describe("repairsComparisonCounts", () => {
  it("agreed, workerOnly, ruleOnly — and D-RW13's wrong can_wait counted beside them, never folded in", () => {
    expect(repairsComparisonCounts([
      { worker: "shop_now", person: "shop_now" }, // agreed
      { worker: "person", person: null }, // agreed: neither chose
      { worker: "can_wait", person: "tow" }, // workerOnly, and a wrong can_wait
      { worker: "not_a_repair", person: null }, // workerOnly
      { worker: "person", person: "shop_now" }, // ruleOnly
      { worker: "undecided", person: "can_wait" }, // ruleOnly
    ])).toEqual({ agreed: 2, workerOnly: 2, ruleOnly: 2, dangerousMisses: 1 });
  });
});

describe("readRepairsShadowComparison", () => {
  const run = (id: string, subject: string, at: string, org = ORG) => ({ id, org_id: org, playbook_key: "repairs", subject_id: subject, created_at: at });
  const step = (run_id: string, step_key: string, outcome: string, detail: unknown, at = "2026-12-10T08:00:00.000Z") => ({ org_id: ORG, run_id, step_key, outcome, detail, run_created_at: at });
  const decide = (decision: unknown) => ({ decision });

  it("each case's newest decided run against the person's acts; policies' acts and other orgs never count", async () => {
    const rec = createSupabaseRecorder({ tables: {
      ops_playbook_runs: postgrestFixture([
        run("r1", "bd-a", "2026-12-10T08:00:00.000Z"),
        run("r2", "bd-a", "2026-12-10T09:00:00.000Z"),
        run("r3", "bd-b", "2026-12-10T10:00:00.000Z"),
        run("r9", "bd-x", "2026-12-10T10:00:00.000Z", OTHER),
      ]),
      ops_playbook_steps: postgrestFixture([
        step("r1", "decide", "done", decide({ outcome: "legit", reason: "can_wait", factIds: ["x"], summary: "s" })),
        step("r2", "decide", "done", decide({ outcome: "escalate", reason: "shop_now: lamp", summary: "s" }), "2026-12-10T09:00:00.000Z"),
        // D-RW82: a Shadow send run ends as a hand-off; its would_act send counts it as shop_now.
        step("r3", "decide", "done", decide({ outcome: "escalate", reason: "not recorded", summary: "s" }), "2026-12-10T10:00:00.000Z"),
        step("r3", "w_send_driver", "would_act", null, "2026-12-10T10:00:00.000Z"),
      ]),
      breakdown_events: postgrestFixture([
        { org_id: ORG, breakdown_id: "bd-a", kind: "chosen", payload: {}, actor_id: "u-1" },
        { org_id: ORG, breakdown_id: "bd-b", kind: "chosen", payload: {}, actor_id: null }, // the worker's own (policy)
      ]),
    } });
    expect(await readRepairsShadowComparison(rec.client, ORG, START, END)).toEqual({ agreed: 1, workerOnly: 1, ruleOnly: 0, dangerousMisses: 0 });
    expectOrgScoped(rec, ORG);
  });

  it("no runs in the window is all zeros, and reads nothing more", async () => {
    const rec = createSupabaseRecorder({ tables: { ops_playbook_runs: postgrestFixture([]) } });
    expect(await readRepairsShadowComparison(rec.client, ORG, START, END)).toEqual({ agreed: 0, workerOnly: 0, ruleOnly: 0, dangerousMisses: 0 });
    expect(rec.queries.map((q) => q.table)).toEqual(["ops_playbook_runs"]);
  });
});
