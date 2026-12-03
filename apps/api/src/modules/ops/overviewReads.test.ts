import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { readPlaybookOverview } from "./overviewReads.js";

/** The Operations page's read of the engine (ORC-R2, asked by lane R): org-scoped head counts, and the breaker's last word. */
const ORG = "00000000-0000-4000-8000-0000000000a1";
const SINCE = "2026-12-03T06:00:00.000Z";

const eqOf = (q: RecordedQuery) => new Map(q.filters().map((f) => [f.col, f.val]));
/** Each head count answers by the filters the read applied, so a count is the query's doing, not the fixture's. */
function counts(q: RecordedQuery) {
  const eq = eqOf(q);
  if (q.table === "ops_playbook_steps") return { data: null, count: eq.get("outcome") === "would_act" ? 41 : 3 };
  if (eq.get("state") === "held") return { data: null, count: 5 };
  if (eq.get("state") === "awaiting_confirm") return { data: null, count: 2 };
  return { data: null, count: 57 };
}

function world(promotions: Array<{ decided_as: string | null; created_at: string }>) {
  return createSupabaseRecorder({
    tables: {
      ops_global_switch: [{ disabled: false, reason: null }],
      ops_playbook_settings: [
        { playbook_key: "idling", mode: "act", pilot_vehicle_ids: ["v1", "v2", "v3"], holdout_vehicle_ids: ["v4"], pilot_all: false },
        { playbook_key: "*", mode: "confirm", pilot_vehicle_ids: [], holdout_vehicle_ids: [], pilot_all: false },
      ],
      ops_playbook_runs: counts,
      ops_playbook_steps: counts,
      // Newest first, as the read orders them; the breaker-only read keeps the breaker's rows.
      ops_promotions: (q) => (eqOf(q).has("decided_as") ? promotions.filter((p) => p.decided_as === eqOf(q).get("decided_as")) : promotions),
    },
  });
}

describe("readPlaybookOverview (ORC-R2, D-ORC28)", () => {
  it("every table read names its org; the global switch is the one table with none (0700)", async () => {
    const rec = world([]);
    await readPlaybookOverview(rec.client, ORG, ["idling", "tires"], SINCE);
    expectOrgScoped(rec, ORG, { exempt: ["ops_global_switch"] });
  });

  it("reads the mode under the org cap, the list sizes, and today's figures from the carrier's day start", async () => {
    const rec = world([]);
    const out = await readPlaybookOverview(rec.client, ORG, ["idling"], SINCE);
    expect(out.orgCap).toBe("confirm");
    expect(out.global).toEqual({ disabled: false, reason: null });
    expect(out.playbooks.get("idling")).toEqual({
      mode: "confirm", // its own `act` under the cap
      pilotVehicles: 3,
      pilotAll: false,
      holdoutVehicles: 1,
      today: { runs: 57, wouldAct: 41, acted: 3, held: 5 },
      awaitingConfirm: 2,
      harmBreaker: { lowered: false, lastTrippedAt: null },
    });
    // Today's counts start at the carrier's day; a confirmation waiting since yesterday still counts.
    const runs = rec.forTable("ops_playbook_runs").map(eqOf);
    expect(runs.find((f) => f.get("state") === "held")?.get("ended_at")).toBe(SINCE);
    expect(runs.find((f) => f.get("state") === "awaiting_confirm")?.has("created_at")).toBe(false);
    for (const q of rec.forTable("ops_playbook_steps")) expect(eqOf(q).get("detail->>playbook")).toBe("idling");
  });

  it("a playbook nobody saved is in Watch with empty lists", async () => {
    const rec = world([]);
    const out = await readPlaybookOverview(rec.client, ORG, ["tires"], SINCE);
    expect(out.playbooks.get("tires")).toMatchObject({ mode: "watch", pilotVehicles: 0, holdoutVehicles: 0, pilotAll: false });
  });

  it("the harm breaker is lowered while its demotion is the newest mode change, and not after a re-promotion (D-ORC33)", async () => {
    const trip = { decided_as: "policy:ops-breaker", created_at: "2026-12-02T10:00:00Z" };
    const lowered = await readPlaybookOverview(world([trip]).client, ORG, ["idling"], SINCE);
    expect(lowered.playbooks.get("idling")!.harmBreaker).toEqual({ lowered: true, lastTrippedAt: trip.created_at });

    const repromoted = await readPlaybookOverview(world([{ decided_as: null, created_at: "2026-12-03T09:00:00Z" }, trip]).client, ORG, ["idling"], SINCE);
    expect(repromoted.playbooks.get("idling")!.harmBreaker).toEqual({ lowered: false, lastTrippedAt: trip.created_at });
  });

  it("a failed count fails the read rather than reading as zero", async () => {
    const rec = createSupabaseRecorder({
      tables: { ops_global_switch: [{ disabled: false }], ops_playbook_settings: [], ops_playbook_runs: { data: null, error: { message: "boom" } }, ops_playbook_steps: { data: null, count: 0 }, ops_promotions: [] },
    });
    await expect(readPlaybookOverview(rec.client, ORG, ["idling"], SINCE)).rejects.toThrow(/boom/);
  });
});
