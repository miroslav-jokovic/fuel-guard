// A reader of the ELD duty segments for a set of drivers over a window — exported so a module that must know a
// driver's duty status AT A PAST INSTANT asks the owner of `hos_duty_segments` (a raw table, D-SEP1) instead of
// reading it. First user: the idling Shadow comparison's wrong-fact check (D-ORC118), which compares the duty status
// a would-be message rested on with the segment the ELD log holds for that moment.
import type { SupabaseClient } from "@supabase/supabase-js";

export interface DutySegmentRead {
  driverId: string;
  status: string;
  startedAt: string;
  endedAt: string | null;
}

/** Segments of these drivers that overlap [from, to). Org-filtered; ids in slices so no `.in()` outgrows a URL. */
export async function readDutySegments(admin: SupabaseClient, orgId: string, driverIds: readonly string[], from: string, to: string): Promise<DutySegmentRead[]> {
  const out: DutySegmentRead[] = [];
  for (let i = 0; i < driverIds.length; i += 100) {
    const { data, error } = await admin
      .from("hos_duty_segments")
      .select("driver_id, status, started_at, ended_at")
      .eq("org_id", orgId)
      .in("driver_id", driverIds.slice(i, i + 100))
      .lt("started_at", to)
      .or(`ended_at.is.null,ended_at.gt.${from}`)
      .limit(5000);
    if (error) throw new Error(`hos_duty_segments: ${error.message}`);
    for (const r of (data ?? []) as { driver_id: string; status: string; started_at: string; ended_at: string | null }[]) {
      out.push({ driverId: r.driver_id, status: r.status, startedAt: r.started_at, endedAt: r.ended_at });
    }
  }
  return out;
}
