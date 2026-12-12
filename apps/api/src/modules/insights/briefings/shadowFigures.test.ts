import { describe, expect, it, vi } from "vitest";
import { briefingPeriod } from "@silvicom/shared";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { WEEK_FIGURES, called, weekTables } from "../../ops/weekReads.fixture.js";

/**
 * ORC-I2's proof ("figures equal the records"): the weekly briefing's Shadow block read through the REAL engine
 * readers (`readWorkerWeeks`, `readShadowDays`) over recorded runs, steps and switch changes, so its fallbacks, its
 * AI cost and its Shadow-day count are the records' own — the same week and hand count as weekReads.test.ts's
 * "counts each figure from the runs and steps, and nothing else". The per-stop comparison is the worker's own reader
 * (lane P's); here it is a stand-in, and the block must carry its answer unchanged. Every other figure is stubbed:
 * figures.test.ts holds them.
 */
vi.mock("../../idle/index.js", () => ({ readFleetIdleVerdict: async () => null, readIdleTruckBoard: async () => null }));
vi.mock("./tireFigures.js", () => ({ readBriefingTires: async () => ({ trucks: 0, trailers: 0, stillOn: 0, rows: [] }) }));
vi.mock("../../fuel-spend/index.js", () => ({ readFindingsSummary: async () => ({ open: 0, recoveredThisQuarter: 0, quarterFrom: "2026-10-01", oldestOpenOn: null }) }));
vi.mock("../../followups/index.js", () => ({ countOpenByCategory: async () => ({}) }));
vi.mock("../../samsara/index.js", () => ({ readSamsaraFeedHealth: async () => ({ feeds: [], alerting: [], error: null }) }));
vi.mock("../../messaging/index.js", () => ({ readOnCallTextGaps: async () => [] }));
vi.mock("../../org/index.js", () => ({ orgTimezone: async () => "America/Chicago" }));
const { readBriefingFigures } = await import("./figures.js");

const ORG = "00000000-0000-4000-8000-0000000000a1";
const env = loadEnv({ NODE_ENV: "test", SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") } as NodeJS.ProcessEnv);

/** The release that put the worker in Shadow went live at 06:17 Chicago on 11/23 (a Monday). */
const SHADOW_SINCE = "2026-11-23T12:17:31.926Z";
/** Turns on four Chicago days of the four weeks to Sunday 11/29: the release's own day, and two on the 24th. */
const TURN_TIMES = [
  { created_at: "2026-11-23T20:00:00+00:00" }, // the release's day began under the release before: not counted
  { created_at: "2026-11-24T15:00:00+00:00" },
  { created_at: "2026-11-24T19:00:00+00:00" },
  { created_at: "2026-11-26T15:00:00+00:00" },
  { created_at: "2026-11-28T15:00:00+00:00" },
];
/** The 28th was switched On at noon and back by evening: not a day of Shadow. */
const PROMOTIONS = [
  { playbook_key: "idling", to_mode: "act", created_at: "2026-11-28T18:00:00+00:00" },
  { playbook_key: "idling", to_mode: "watch", created_at: "2026-11-29T01:00:00+00:00" },
];

function world() {
  const week = weekTables();
  return createSupabaseRecorder({
    tables: {
      ops_playbook_settings: [{ playbook_key: "idling", mode: "watch" }],
      ops_playbook_runs: week.ops_playbook_runs,
      // `readShadowDays` asks the turns' times alone; every other step read is the week's.
      ops_playbook_steps: (q) => (called(q, "select")[0]?.[0] === "created_at" ? TURN_TIMES : (week.ops_playbook_steps as (x: typeof q) => unknown[])(q)),
      ops_promotions: PROMOTIONS,
    },
  });
}

describe("the briefing's Shadow block, read from the engine's records (ORC-I2)", () => {
  it("the Shadow block's fallbacks, AI cost and Shadow days equal the step records, and the comparison is the worker's own answer", async () => {
    const rec = world();
    const compare = vi.fn(async () => ({ agreed: 14, workerOnly: 3, ruleOnly: 2 }));
    const f = await readBriefingFigures(rec.client, env, ORG, briefingPeriod("weekly", "2026-11-30"), ["admin"], new Date("2026-11-30T13:00:00Z"), [{ key: "idling", label: "Idling", compare, shadowSince: SHADOW_SINCE }]);
    expect(f.shadow).toEqual({
      from: "2026-11-23",
      to: "2026-11-29",
      workers: [
        {
          key: "idling",
          label: "Idling",
          comparison: { agreed: 14, workerOnly: 3, ruleOnly: 2, wrongFacts: null, dangerousMisses: null },
          fallbackTurns: WEEK_FIGURES.fallbackTurns,
          aiCostUsd: WEEK_FIGURES.aiCostMicroUsd / 1_000_000,
          shadowDays: { counted: 2, since: "2026-11-23", wrongFactOn: null }, // the 24th and the 26th; the 23rd began before the release, the 28th's switch changed
        },
      ],
    });
    // The week the comparison was asked about is the briefing's own, Monday to Sunday in Chicago.
    expect(compare).toHaveBeenCalledWith(ORG, "2026-11-23T06:00:00.000Z", "2026-11-30T06:00:00.000Z");
    expectOrgScoped(rec, ORG);
  });
  it("a wrong fact after the release restarts the count, naming its day, and one before the release is out of range (D-ORC118)", async () => {
    // The worker's own reader, asked per window: wrong facts at the instants given, none elsewhere.
    const at = (instants: string[]) =>
      vi.fn(async (_org: string, start: string, end: string) => ({
        agreed: 14,
        workerOnly: 3,
        ruleOnly: 2,
        wrongFacts: instants.filter((t) => Date.parse(t) >= Date.parse(start) && Date.parse(t) < Date.parse(end)).length,
      }));
    const read = (compare: ReturnType<typeof at>) =>
      readBriefingFigures(world().client, env, ORG, briefingPeriod("weekly", "2026-11-30"), ["admin"], new Date("2026-11-30T13:00:00Z"), [{ key: "idling", label: "Idling", compare, shadowSince: SHADOW_SINCE }]);

    // 11/26 at 9:00 Chicago, after the release: the count stops, and the day is named.
    const after = (await read(at(["2026-11-26T15:00:00Z"]))).shadow.workers[0]!;
    expect(after.shadowDays).toEqual({ counted: 0, since: "2026-11-23", wrongFactOn: "2026-11-26" });
    expect(after.comparison).toEqual({ agreed: 14, workerOnly: 3, ruleOnly: 2, wrongFacts: 1, dangerousMisses: null });

    // 11/23 at 05:00 Chicago, an hour before the release went live: not this release's, so the count stands.
    const before = (await read(at(["2026-11-23T11:00:00Z"]))).shadow.workers[0]!;
    expect(before.shadowDays).toEqual({ counted: 2, since: "2026-11-23", wrongFactOn: null });
  });
});
