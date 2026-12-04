import type { SupabaseClient } from "@supabase/supabase-js";
import { bolTieOut, isDocumentSlot, stopReadState, stopReadVerdict, type StopReadCheck } from "@silvicom/shared";
import { driverScanOfRead, getRead, latestReadOfDriverScan } from "../document-reading/index.js";
import { stopReadContext } from "./stopReadContext.js";

/**
 * Where each document the driver sent from one stop stands (LOAD-WIZARD-PLAN W7c) — "reading", "read", "add page 2",
 * or "the office is checking it" — judged exactly as the placard job judges it: W6b0's tie-out against the McLeod
 * order, W4's `stopReadVerdict` with the driver's own page count. One verdict, two readers of it.
 *
 * A read made before a late page arrived does not cover every photo: that slot is "reading" until the late page's
 * read exists, never the older read's verdict about fewer pages. Org-scoped throughout; the route has already
 * checked the stop is this driver's (`driver_load_access`).
 */
export async function stopReadChecks(admin: SupabaseClient, orgId: string, stopId: string): Promise<StopReadCheck[]> {
  const { data, error } = await admin.from("load_stop_photos").select("id, slot").eq("org_id", orgId).eq("stop_id", stopId);
  if (error) throw new Error(`load_stop_photos: ${error.message}`);
  const bySlot = new Map<string, string[]>();
  for (const p of (data ?? []) as { id: string; slot: string }[]) {
    if (isDocumentSlot(p.slot)) bySlot.set(p.slot, [...(bySlot.get(p.slot) ?? []), p.id]);
  }
  const checks: StopReadCheck[] = [];
  for (const [slot, photoIds] of bySlot) checks.push({ slot, ...(await checkOf(admin, orgId, photoIds)) });
  return checks;
}

async function checkOf(admin: SupabaseClient, orgId: string, photoIds: string[]): Promise<Omit<StopReadCheck, "slot">> {
  const readId = await latestReadOfDriverScan(admin, orgId, photoIds);
  if (!readId) return { state: "reading" };
  const read = await getRead(admin, orgId, readId);
  if ("code" in read) throw new Error(`read ${readId}: ${read.code}`);
  if (read.status !== "done") return stopReadState(read.status, null);
  const scan = await driverScanOfRead(admin, orgId, readId);
  if (!scan || photoIds.some((id) => !scan.photoIds.includes(id))) return { state: "reading" };
  const ctx = await stopReadContext(admin, orgId, scan.photoIds);
  if (!ctx) return { state: "office_checking" };
  const verdict = stopReadVerdict({
    slot: ctx.slot === "pod" ? "pod" : "bol", evidence: read.evidence, audit: read.paperAudit,
    declaredPages: ctx.declaredPages, imageCount: scan.imageCount, tieOut: bolTieOut(read.evidence, ctx.order).tieOut,
  });
  return stopReadState("done", verdict);
}
