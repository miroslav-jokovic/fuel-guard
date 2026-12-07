import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { testEnv } from "../../testing/testEnv.js";
import { syncTrailerAir, TRAILER_AIR_BACKFILL_DAYS } from "./trailerAirSync.js";

// Synthetic shapes of the 2026-12-06 trailer study (no fleet data): voltage every 10 minutes, 13.9 V on tractor
// power; the lamp reports on a change. Trailer T1 is ours; T9 sends a lamp but has no 360 trailer row.
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const env = testEnv();
const NOW = new Date("2026-11-20T20:00:00Z"); // 14:00 in Chicago: "today" is 11-20, its day starts 06:00Z
const at = (iso: string) => Date.parse(iso);
const HOOKUP = at("2026-11-20T15:00:00Z");

interface Reading {
  entityId: string;
  happenedAtTime: string;
  value: unknown;
}
const READINGS: Record<string, Reading[]> = { atisLamp: [], trailerVoltage: [], gpsSpeed: [] };
for (let t = at("2026-10-20T00:00:00Z"); t < NOW.getTime(); t += 10 * 60_000) {
  READINGS.trailerVoltage!.push({ entityId: "T1", happenedAtTime: new Date(t).toISOString(), value: t >= HOOKUP ? 13.9 : 0.1 });
}
READINGS.atisLamp!.push(
  { entityId: "T1", happenedAtTime: "2026-11-19T18:00:00Z", value: "off" }, // parked alone all day; the lamp still reports
  { entityId: "T1", happenedAtTime: "2026-11-20T15:02:00Z", value: "on" },
  { entityId: "T1", happenedAtTime: "2026-11-20T15:32:00Z", value: "off" },
  { entityId: "T9", happenedAtTime: "2026-11-20T15:00:00Z", value: "off" },
);

function samsara() {
  const calls: URL[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url);
    const from = Date.parse(url.searchParams.get("startTime")!);
    const to = Date.parse(url.searchParams.get("endTime")!);
    const ids = url.searchParams.get("entityIds")?.split(",") ?? null;
    const data = (READINGS[url.searchParams.get("readingId")!] ?? []).filter((r) => {
      const t = Date.parse(r.happenedAtTime);
      return t >= from && t < to && (ids === null || ids.includes(r.entityId));
    });
    return new Response(JSON.stringify({ data, pagination: { hasNextPage: false } }), { status: 200 });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function seed(existingRows: boolean) {
  return createSupabaseRecorder({
    tables: {
      organizations: { data: { operating_hours: { tz: "America/Chicago" } } },
      trailers: { data: [{ id: "trailer-1", samsara_asset_id: "T1" }] },
      trailer_air_days: { data: existingRows ? [{ day: "2026-11-19" }] : [] },
    },
  });
}

describe("syncTrailerAir", () => {
  it("re-derives today and yesterday in the org's zone, one whole row per lamp trailer per day, and counts the unmapped", async () => {
    const rec = seed(true);
    const { calls, fetchImpl } = samsara();
    const r = await syncTrailerAir(rec.client, env, ORG, { now: NOW, fetchImpl, tokenOverride: "t" });
    expect(r).toMatchObject({ days: 2, backfill: false, lampTrailers: 1, unmapped: 1, finishedRefills: 1, unhookedRefills: 0 });

    const writes = rec.forTable("trailer_air_days").filter((q) => q.write);
    const rows = writes.flatMap((q) => q.write!.payload as Array<Record<string, unknown>>);
    expect(rows.map((x) => x.day)).toEqual(["2026-11-19", "2026-11-20"]);
    expect(rows[1]).toMatchObject({ org_id: ORG, trailer_id: "trailer-1", hookups: 1, lit_hookups: 1, refills_finished_min: [30] });
    expect(rows[0]).toMatchObject({ hookups: 0, refills_finished_min: [] });
    // Every column, every time: a full-row replace, never a partial upsert.
    for (const row of rows) expect(Object.keys(row)).toHaveLength(19);
    expectOrgScoped(rec, ORG);

    // Voltage only for the lamp trailers we know; speed only for those whose lamp lit (none on 11-19).
    const volt = calls.filter((u) => u.searchParams.get("readingId") === "trailerVoltage");
    expect(volt.map((u) => u.searchParams.get("entityIds"))).toEqual(["T1", "T1"]);
    const speed = calls.filter((u) => u.searchParams.get("readingId") === "gpsSpeed");
    expect(speed.map((u) => u.searchParams.get("entityIds"))).toEqual(["T1"]);
    expect(calls.every((u) => u.searchParams.get("entityIds") !== "T9")).toBe(true);
  });

  it(`an org's first run derives the ${TRAILER_AIR_BACKFILL_DAYS} days Samsara keeps`, async () => {
    const rec = seed(false);
    const { fetchImpl } = samsara();
    const r = await syncTrailerAir(rec.client, env, ORG, { now: NOW, fetchImpl, tokenOverride: "t" });
    expect(r).toMatchObject({ days: TRAILER_AIR_BACKFILL_DAYS, backfill: true });
  });

  it("a Samsara refusal fails the run instead of writing part of a day", async () => {
    const rec = seed(true);
    const fetchImpl = (async () => new Response("{}", { status: 400 })) as unknown as typeof fetch;
    await expect(syncTrailerAir(rec.client, env, ORG, { now: NOW, fetchImpl, tokenOverride: "t" })).rejects.toThrow(
      /atisLamp answered 400/,
    );
    expect(rec.forTable("trailer_air_days").filter((q) => q.write)).toEqual([]);
  });
});
