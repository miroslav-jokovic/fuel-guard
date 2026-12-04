import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The newest shipping-document read of a driver's scanned pages (LOAD-WIZARD-PLAN W7c) — `driverScanOfRead` walked
 * forwards: photos → their `driver_scan` sources (`origin_ref`) → pages → the assemblies holding them → reads.
 * The driver's stop screen asks this to say "BOL read" or "retake page 2". Null when no read exists yet (the job
 * that files the pages has not run). No link table: the join is the link (W1).
 */
export async function latestReadOfDriverScan(admin: SupabaseClient, orgId: string, photoIds: readonly string[]): Promise<string | null> {
  if (photoIds.length === 0) return null;
  const { data: sources, error: sErr } = await admin
    .from("document_sources").select("id").eq("org_id", orgId).eq("origin", "driver_scan").in("origin_ref", [...photoIds]);
  if (sErr) throw new Error(`document_sources: ${sErr.message}`);
  const sourceIds = ((sources ?? []) as { id: string }[]).map((s) => s.id);
  if (sourceIds.length === 0) return null;

  const { data: pages, error: pErr } = await admin.from("document_pages").select("id").eq("org_id", orgId).in("source_id", sourceIds);
  if (pErr) throw new Error(`document_pages: ${pErr.message}`);
  const pageIds = ((pages ?? []) as { id: string }[]).map((p) => p.id);
  if (pageIds.length === 0) return null;

  const { data: members, error: mErr } = await admin
    .from("document_assembly_pages").select("assembly_id").eq("org_id", orgId).in("page_id", pageIds);
  if (mErr) throw new Error(`document_assembly_pages: ${mErr.message}`);
  const assemblyIds = [...new Set(((members ?? []) as { assembly_id: string }[]).map((m) => m.assembly_id))];
  if (assemblyIds.length === 0) return null;

  const { data: reads, error: rErr } = await admin
    .from("document_reads").select("id").eq("org_id", orgId).eq("profile", "shipping_document").in("assembly_id", assemblyIds)
    .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1);
  if (rErr) throw new Error(`document_reads: ${rErr.message}`);
  return ((reads ?? []) as { id: string }[])[0]?.id ?? null;
}
