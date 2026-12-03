import type { SupabaseClient } from "@supabase/supabase-js";
import { driverScanOfRead } from "../document-reading/index.js";
import { stopReadContext } from "../loads/index.js";

/**
 * The two facts the driver app needs to ask for the four-side placard photo (LOAD-WIZARD-PLAN D-LW16): which stop's
 * BOL a scan-proposed record was read from, and — once approved — whether it requires any placard. Derived per read,
 * never stored: the stop is the reader's own join (read → assembly → sources → `load_stop_photos`, W6b's
 * `driverScanOfRead` + `stopReadContext`), and the placards are the record's latest run.
 *
 * Bounded by the driver's history (≤ 50 records, `GET /api/me/hazmat/loads`) and only records that came from a scan
 * walk the join, so a driver's list costs a few reads. A join that fails answers "no stop", which asks for no photo:
 * a missing evidence prompt is recoverable at the office, a wrong one at the dock is not.
 */
export interface PlacardPhotoFacts {
  placardStopId: string | null;
  placardsRequired: boolean | null;
}

export async function placardPhotoFacts(
  admin: SupabaseClient,
  orgId: string,
  records: readonly { id: string; status: string; source_read_id: string | null }[],
): Promise<Map<string, PlacardPhotoFacts>> {
  const out = new Map<string, PlacardPhotoFacts>();
  const cleared = records.filter((r) => r.status === "cleared").map((r) => r.id);
  const required = new Map<string, boolean>();
  if (cleared.length > 0) {
    const { data, error } = await admin
      .from("hazmat_runs")
      .select("load_id, verdict, created_at")
      .eq("org_id", orgId)
      .in("load_id", cleared)
      .order("created_at", { ascending: false });
    if (error) throw new Error(`hazmat_runs: ${error.message}`);
    for (const run of (data ?? []) as { load_id: string; verdict: unknown }[]) {
      if (required.has(run.load_id)) continue;
      const placards = (run.verdict as { placards?: { required?: unknown } } | null)?.placards?.required;
      required.set(run.load_id, Array.isArray(placards) && placards.length > 0);
    }
  }
  await Promise.all(records.map(async (r) => {
    out.set(r.id, {
      placardStopId: r.source_read_id ? await stopOfRead(admin, orgId, r.source_read_id) : null,
      placardsRequired: r.status === "cleared" ? (required.get(r.id) ?? false) : null,
    });
  }));
  return out;
}

async function stopOfRead(admin: SupabaseClient, orgId: string, readId: string): Promise<string | null> {
  try {
    const scan = await driverScanOfRead(admin, orgId, readId);
    if (!scan) return null;
    return (await stopReadContext(admin, orgId, scan.photoIds))?.stopId ?? null;
  } catch {
    return null;
  }
}
