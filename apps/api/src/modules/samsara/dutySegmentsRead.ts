// A reader of the ELD duty segments for a set of drivers over a window — exported so a module that must know a
// driver's duty status AT A PAST INSTANT asks the owner of `hos_duty_segments` (a raw table, D-SEP1) instead of
// reading it. First user: the idling Shadow comparison's wrong-fact check (D-ORC118), which compares the duty status
// a would-be message rested on with the segment the ELD log holds for that moment; second, the live rail's
// `duty_disagree` check (opsRails.ts).
//
// ── WHY TWO READS, NOT ONE ───────────────────────────────────────────────────────────────────────────────────
// "Overlaps [from, to)" was one query — `started_at < to and (ended_at is null or ended_at > from)` — and it had two
// faults, both measured on production 2026-12-09 (1.78 M rows, 792 MB):
//  · nothing bounds `started_at` from below, so the (org_id, driver_id, started_at) index walks each driver's WHOLE
//    history and filters on `ended_at`: ~3,100 rows read per driver to keep ~11, 7.2 s for one Shadow day against
//    the 8 s statement timeout, which it hit on the first run;
//  · it was one `.limit(5000)` per 100 drivers, which PostgREST caps at 1,000 rows — a three-day window has 5,892.
// The same set is two index ranges: the segments that START inside the window (paged to the end), and, per driver,
// the newest segment that started BEFORE it, kept when it is still open at `from`. Segments of one driver follow
// one another, so that newest earlier segment is the only one that can reach into the window.
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPagedIn } from "@silvicom/shared";

export interface DutySegmentRead {
  driverId: string;
  status: string;
  startedAt: string;
  endedAt: string | null;
  /** When the collector first wrote the row: what the log held at a past instant is the rows written by then. */
  writtenAt: string;
}

type Row = { driver_id: string; status: string; started_at: string; ended_at: string | null; created_at: string };
const COLS = "driver_id, status, started_at, ended_at, created_at";
const toRead = (r: Row): DutySegmentRead => ({ driverId: r.driver_id, status: r.status, startedAt: r.started_at, endedAt: r.ended_at, writtenAt: r.created_at });

/** How many drivers' "segment in force at `from`" reads run at once: one indexed row each. */
const AT_START_CONCURRENCY = 8;

/** Segments of these drivers that overlap [from, to). Org-filtered; ids in slices so no `.in()` outgrows a URL. */
export async function readDutySegments(admin: SupabaseClient, orgId: string, driverIds: readonly string[], from: string, to: string): Promise<DutySegmentRead[]> {
  const ids = [...new Set(driverIds)];
  if (ids.length === 0) return [];
  const inside = fetchAllPagedIn<Row>(ids, (slice) => (a, b) =>
    admin
      .from("hos_duty_segments")
      .select(COLS)
      .eq("org_id", orgId)
      .in("driver_id", [...slice])
      .gte("started_at", from)
      .lt("started_at", to)
      .order("driver_id", { ascending: true })
      .order("started_at", { ascending: true })
      .range(a, b),
  ).catch((e: Error) => {
    throw new Error(`hos_duty_segments: ${e.message}`);
  });

  const atStart: Row[] = [];
  const queue = [...ids];
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      const { data, error } = await admin
        .from("hos_duty_segments")
        .select(COLS)
        .eq("org_id", orgId)
        .eq("driver_id", id)
        .lt("started_at", from)
        .order("started_at", { ascending: false })
        .limit(1);
      if (error) throw new Error(`hos_duty_segments: ${error.message}`);
      const r = (data ?? [])[0] as Row | undefined;
      if (r && (r.ended_at === null || Date.parse(r.ended_at) > Date.parse(from))) atStart.push(r);
    }
  };
  const [rows] = await Promise.all([inside, Promise.all(Array.from({ length: Math.min(AT_START_CONCURRENCY, ids.length) }, worker))]);
  return [...atStart, ...rows].map(toRead);
}
