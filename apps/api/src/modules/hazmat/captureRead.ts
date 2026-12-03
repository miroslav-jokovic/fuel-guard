import type { SupabaseClient } from "@supabase/supabase-js";
import { stopReadVerdict } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { getRead, readDriverPages, type DriverPagesRead } from "../document-reading/index.js";
import { startManualAnalysis } from "./hazmatAnalysis.js";
import { attachCaptureRead, transitionLoad } from "./hazmatLoads.js";
import { decideStopPlacards } from "./stopProposal.js";

/**
 * The driver's own hazmat check reads its BOL through the document reader (LOAD-WIZARD-PLAN W5, D-LW1: one pipeline,
 * never a second). Until W5 a driver's capture went to `hazmatExtraction` — a separate two-model photo reader that
 * could auto-clear a record on its own read. Now the pages the driver photographed (`hazmat_documents`, bucket
 * `hazmat`) are filed as `driver_scan` sources named by their `hazmat_documents` id, read once as one document, and
 * the read is judged by the same checks as a stop's BOL (W4's `stopReadVerdict`, W6b's `decideStopPlacards`).
 *
 * Fail closed, every branch (D-LW2):
 *   - read passes every check → its lines become the record's, and the run is held for a person (D-LW2.7);
 *   - the paper names no hazmat → held for a person, who confirms it with the pages beside the record;
 *   - anything else (a check failed, the read failed, a page was refused) → `extraction_failed`, which can never be
 *     cleared as it stands: the reviewer sends it back for a new photo or corrects it.
 * A standalone check has no McLeod order: its tie-out is `no_order` (D-LW17) — not compared, rather than failed —
 * and every other layer of W4's verdict still decides.
 */
export const CAPTURE_NOT_READ_FLAG = "extraction_failed";
const HAZMAT_BUCKET = "hazmat";

/** The job's body: the record's BOL pages, in page order, become one reader document. */
export async function runCaptureRead(
  admin: SupabaseClient, env: Env, orgId: string, hazmatLoadId: string, requestedBy: string,
): Promise<DriverPagesRead> {
  const { data: rec, error: rErr } = await admin
    .from("hazmat_loads").select("driver_id").eq("org_id", orgId).eq("id", hazmatLoadId).maybeSingle();
  if (rErr) throw new Error(`hazmat_loads: ${rErr.message}`);
  const driverId = (rec as { driver_id: string | null } | null)?.driver_id ?? null;
  const { data, error } = await admin
    .from("hazmat_documents").select("id, storage_path")
    .eq("org_id", orgId).eq("load_id", hazmatLoadId).eq("kind", "bol")
    .order("page", { ascending: true }).order("created_at", { ascending: true }).order("id", { ascending: true });
  if (error) throw new Error(`hazmat_documents: ${error.message}`);
  const out = await readDriverPages(admin, env, orgId, ((data ?? []) as { id: string; storage_path: string }[]).map((d) => ({
    id: d.id,
    driverId,
    bytes: async () => {
      const { data: blob, error: dErr } = await admin.storage.from(HAZMAT_BUCKET).download(d.storage_path);
      if (dErr || !blob) throw new Error(`storage ${d.storage_path}: ${dErr?.message ?? "no object"}`);
      return Buffer.from(await blob.arrayBuffer());
    },
  })), requestedBy);
  // No read will come: settle the record for a person now rather than leave it "Analyzing" for ever.
  if (out.outcome !== "read_requested") await holdUnread(admin, env, orgId, hazmatLoadId);
  return out;
}

/** The driver's capture record a read was made of, when every page is one record's BOL page. Null otherwise. */
export async function captureOfRead(admin: SupabaseClient, orgId: string, pageIds: readonly string[]): Promise<string | null> {
  if (pageIds.length === 0) return null;
  const { data, error } = await admin.from("hazmat_documents").select("id, load_id").eq("org_id", orgId).in("id", [...pageIds]);
  if (error) throw new Error(`hazmat_documents: ${error.message}`);
  const rows = (data ?? []) as { id: string; load_id: string }[];
  const records = new Set(rows.map((r) => r.load_id));
  return rows.length === pageIds.length && records.size === 1 ? [...records][0]! : null;
}

export type CaptureSettled =
  | { outcome: "proposed" | "no_hazmat" | "needs_person"; hazmatLoadId: string; runId: string }
  | { outcome: "read_not_finished" | "not_extracting"; hazmatLoadId: string };

/** Once the read is finished (done or failed): attach it, and run the engine held for a person. */
export async function settleCaptureRead(
  admin: SupabaseClient, env: Env, orgId: string, hazmatLoadId: string, readId: string, imageCount: number,
): Promise<CaptureSettled> {
  const read = await getRead(admin, orgId, readId);
  if ("code" in read) throw new Error(`[hazmat-capture] read ${readId}: ${read.code}`);
  if (read.status !== "done" && read.status !== "failed") return { outcome: "read_not_finished", hazmatLoadId };

  const { data: rec, error } = await admin
    .from("hazmat_loads").select("vehicle_id, trailer_id, driver_id").eq("org_id", orgId).eq("id", hazmatLoadId).maybeSingle();
  if (error) throw new Error(`hazmat_loads: ${error.message}`);
  const r = rec as { vehicle_id: string | null; trailer_id: string | null; driver_id: string | null } | null;
  const decision = read.status === "done" && r
    ? await decideStopPlacards(admin, orgId, {
      readId, status: read.status, result: read.result, evidence: read.evidence,
      verdict: stopReadVerdict({ slot: "bol", evidence: read.evidence, audit: read.paperAudit, declaredPages: null, imageCount, tieOut: "no_order" }),
      loadId: "", vehicleId: r.vehicle_id, trailerId: r.trailer_id, driverId: r.driver_id, plannedPickupAt: null,
    })
    : null;
  const lines = decision?.kind === "propose" ? decision.engineLines : null;
  const attached = await attachCaptureRead(admin, orgId, hazmatLoadId, readId, lines);
  if (attached === "not_extracting") return { outcome: "not_extracting", hazmatLoadId };
  const trusted = attached === "attached" && (decision?.kind === "propose" || decision?.kind === "no_hazmat");
  const { runId } = startManualAnalysis(admin, orgId, hazmatLoadId, env, trusted ? [] : [CAPTURE_NOT_READ_FLAG]);
  return { outcome: !trusted ? "needs_person" : decision!.kind === "propose" ? "proposed" : "no_hazmat", hazmatLoadId, runId };
}

async function holdUnread(admin: SupabaseClient, env: Env, orgId: string, hazmatLoadId: string): Promise<void> {
  const { data, error } = await admin.from("hazmat_loads").select("status").eq("org_id", orgId).eq("id", hazmatLoadId).maybeSingle();
  if (error) throw new Error(`hazmat_loads: ${error.message}`);
  if ((data as { status: string } | null)?.status !== "extracting") return;
  startManualAnalysis(admin, orgId, hazmatLoadId, env, [CAPTURE_NOT_READ_FLAG]);
}

/** The submit step: move the record to "Analyzing" while its pages are read. */
export async function beginCaptureRead(admin: SupabaseClient, orgId: string, hazmatLoadId: string): Promise<void> {
  const t = await transitionLoad(admin, orgId, hazmatLoadId, "start_extraction");
  if ("error" in t) throw new Error(`[hazmat-capture] ${hazmatLoadId} start: ${t.error}`);
}
