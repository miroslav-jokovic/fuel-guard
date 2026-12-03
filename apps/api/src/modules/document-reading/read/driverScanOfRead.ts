import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Which driver-scan photos a read was made of (LOAD-WIZARD-PLAN W6b). A stop's BOL reaches the reader as
 * `driver_scan` sources whose `origin_ref` is the `load_stop_photos` id (`intakeDriverScan`, W1), assembled in
 * capture order. W1 deliberately keeps no link table between a stop and its read — the join below IS the link,
 * so it cannot drift — and this is that join walked backwards, for the step that runs once the read is done.
 *
 * Read → assembly pages → pages → sources. Null when the read is not an assembly's, or any of its sources is not
 * a driver scan: a read that mixes an office upload into a stop's pages is not the driver's stop document, and
 * the caller must not treat it as one. The reader's tables are this module's, so the walk lives here; what the
 * photo ids mean (a stop, a slot) is the loads module's to say.
 */
export interface DriverScanOfRead {
  photoIds: string[];
  /** Images in the assembly — `stopReadVerdict`'s `imageCount`. */
  imageCount: number;
}

export async function driverScanOfRead(admin: SupabaseClient, orgId: string, readId: string): Promise<DriverScanOfRead | null> {
  const { data: read, error: rErr } = await admin
    .from("document_reads").select("assembly_id").eq("org_id", orgId).eq("id", readId).maybeSingle();
  if (rErr) throw new Error(`document_reads: ${rErr.message}`);
  const assemblyId = (read as { assembly_id: string | null } | null)?.assembly_id ?? null;
  if (!assemblyId) return null;

  const { data: members, error: mErr } = await admin
    .from("document_assembly_pages").select("page_id, position").eq("org_id", orgId).eq("assembly_id", assemblyId);
  if (mErr) throw new Error(`document_assembly_pages: ${mErr.message}`);
  const pageIds = ((members ?? []) as Array<{ page_id: string }>).map((m) => m.page_id);
  if (pageIds.length === 0) return null;

  const { data: pages, error: pErr } = await admin
    .from("document_pages").select("id, source_id").eq("org_id", orgId).in("id", pageIds);
  if (pErr) throw new Error(`document_pages: ${pErr.message}`);
  const sourceIds = [...new Set(((pages ?? []) as Array<{ source_id: string }>).map((p) => p.source_id))];

  const { data: sources, error: sErr } = await admin
    .from("document_sources").select("id, origin, origin_ref").eq("org_id", orgId).in("id", sourceIds);
  if (sErr) throw new Error(`document_sources: ${sErr.message}`);
  const rows = (sources ?? []) as Array<{ origin: string; origin_ref: string | null }>;
  if (rows.length !== sourceIds.length || rows.some((s) => s.origin !== "driver_scan" || !s.origin_ref)) return null;
  return { photoIds: [...new Set(rows.map((s) => s.origin_ref!))], imageCount: pageIds.length };
}
