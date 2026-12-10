import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { forgetTrailerAirStandings, readTrailerAirStandings } from "./trailerAirReads.js";

// Synthetic ids and shapes, no fleet data.
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const LEAKY = "00000000-0000-4000-8000-0000000000d1";
const FINE = "00000000-0000-4000-8000-0000000000d2";
const NOW = new Date("2026-12-08T03:00:00Z"); // 21:00 on 12-07 in Chicago: "yesterday" there is 12-06

const dbRow = (trailer: string, day: string, refills: number[]) => ({
  trailer_id: trailer,
  day,
  powered_minutes: 600,
  hookups: 2,
  lit_hookups: refills.length,
  refills_finished_min: refills.map(String), // numeric[] arrives as strings
  refills_unhooked: 0,
  refills_open: 0,
  on_road_minutes: "0.0",
  on_road_episodes: 0,
  parked_minutes: "0.0",
  blips: 0,
  lamp_on_unpowered: 0,
  lamp_readings: 10,
  volt_readings: 144,
  speed_readings: 0,
});
const days = (first: string, n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${first}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
// LEAKY leaks 40 minutes a day from 10-01 (first bad day 10-05, past the 14-day window); FINE tops up 2 minutes.
const ROWS = [...days("2026-10-01", 70).map((d) => dbRow(LEAKY, d, [40])), ...days("2026-11-20", 20).map((d) => dbRow(FINE, d, [2]))];

/** Applies the query's own day / trailer filters, so a reader that filtered wrongly would get the wrong rows. */
function airDays(q: RecordedQuery) {
  const lte = q.ops.find((o) => o.method === "lte" && o.args[0] === "day")?.args[1] as string | undefined;
  const ids = q.ops.find((o) => o.method === "in" && o.args[0] === "trailer_id")?.args[1] as string[] | undefined;
  const from = q.ops.find((o) => o.method === "gte" && o.args[0] === "day")?.args[1] as string | undefined;
  return ROWS.filter((r) => (!from || r.day >= from) && (!lte || r.day <= lte) && (!ids || ids.includes(r.trailer_id)));
}

describe("readTrailerAirStandings (the repair worker's only way into trailer_air_days, D-RW42)", () => {
  it("judges yesterday in the org's zone over its 14 days, then reads the bad trailers' whole history for the run's first day — org-scoped and paged", async () => {
    const rec = createSupabaseRecorder({ tables: { organizations: { data: { operating_hours: { tz: "America/Chicago" } } }, trailer_air_days: airDays } });
    const r = await readTrailerAirStandings(rec.client, ORG, NOW);
    expectOrgScoped(rec, ORG);

    expect(r.asOfDay).toBe("2026-12-06");
    const reads = rec.forTable("trailer_air_days");
    expect(reads).toHaveLength(2);
    expect(reads[0]!.ops.some((o) => o.method === "gte" && o.args[0] === "day" && o.args[1] === "2026-11-23")).toBe(true);
    expect(reads.every((q) => q.ops.some((o) => o.method === "lte" && o.args[0] === "day" && o.args[1] === "2026-12-06"))).toBe(true);
    expect(reads.every((q) => q.ops.some((o) => o.method === "range"))).toBe(true);
    // the history read asks only for the bad trailer
    expect(reads[1]!.ops.find((o) => o.method === "in")?.args).toEqual(["trailer_id", [LEAKY]]);

    const by = new Map(r.standings.map((s) => [s.trailerId, s]));
    expect(by.get(LEAKY)).toMatchObject({ leakSince: "2026-10-05", refillNeverFinishesSince: null, verdict: { days: 14, refillMedianMin: 40, leak: true } });
    expect(by.get(FINE)).toMatchObject({ leakSince: null, verdict: { days: 14, refillMedianMin: 2, leak: false } });
  });

  it("no bad trailer: one read, no history read", async () => {
    const rec = createSupabaseRecorder({
      tables: { organizations: { data: { operating_hours: { tz: "America/Chicago" } } }, trailer_air_days: (q) => airDays(q).filter((r) => r.trailer_id === FINE) },
    });
    const r = await readTrailerAirStandings(rec.client, ORG, NOW);
    expect(rec.forTable("trailer_air_days")).toHaveLength(1);
    expect(r.standings.map((s) => s.trailerId)).toEqual([FINE]);
  });

  it("audit T1#9: a second ask for the same org and day is answered without re-reading trailer_air_days; the sync's forget, or a new day, reads again", async () => {
    const rec = createSupabaseRecorder({ tables: { organizations: { data: { operating_hours: { tz: "America/Chicago" } } }, trailer_air_days: airDays } });
    const first = await readTrailerAirStandings(rec.client, ORG, NOW);
    const again = await readTrailerAirStandings(rec.client, ORG, new Date(NOW.getTime() + 5 * 60_000));
    expect(again).toBe(first);
    expect(rec.forTable("trailer_air_days")).toHaveLength(2);

    forgetTrailerAirStandings(ORG);
    await readTrailerAirStandings(rec.client, ORG, NOW);
    expect(rec.forTable("trailer_air_days")).toHaveLength(4);

    const nextDay = await readTrailerAirStandings(rec.client, ORG, new Date(NOW.getTime() + 86_400_000));
    expect(nextDay.asOfDay).toBe("2026-12-07");
    expect(rec.forTable("trailer_air_days")).toHaveLength(6);
  });

  it("a failed read is never kept: the next ask reads again", async () => {
    let fail = true;
    const rec = createSupabaseRecorder({
      tables: {
        organizations: { data: { operating_hours: { tz: "America/Chicago" } } },
        trailer_air_days: (q) => {
          if (fail) throw new Error("connection reset");
          return airDays(q);
        },
      },
    });
    await expect(readTrailerAirStandings(rec.client, ORG, NOW)).rejects.toThrow();
    fail = false;
    expect((await readTrailerAirStandings(rec.client, ORG, NOW)).standings.length).toBe(2);
  });
});
