import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DOCUMENT_BUCKET } from "../../document-reading/index.js";

/**
 * D-RW35's `readBillBytes(orgId, documentSourceId) → bytes + sha256`, implemented by lane B from document intake's
 * stored file (REPAIR-WORKER-PLAN §4e; lane F's `fleetpal.open_work_order` attaches these bytes to the FleetPal
 * invoice). A 360 work order drafted from a bill carries `document_source_id` + `bill_sha256` (0737's
 * `repair_work_orders_bill_whole`), so the bytes are read back from the source, never from mail.
 *
 * The file is where `runIntake` put it: the source row's own `storage_path` in the private `document-intake`
 * bucket (`<org>/<source>/source-<sha256>`, storage.ts). The path is read from the row, never rebuilt, so a
 * source that intake folded into another (the same bytes registered twice) still answers with its own file.
 * The row is looked up by org AND id: the service role bypasses RLS, so the org filter is the tenant boundary.
 *
 * The bytes are hashed on the way out and must equal the row's SHA-256. A mismatch is refused, never sent:
 * a FleetPal invoice must carry exactly the file the approver saw.
 */
export type BillBytes =
  | { ok: true; bytes: Buffer; sha256: string; mime: string }
  | { ok: false; code: "not_found" | "storage_failed" | "hash_mismatch"; error: string };

export async function readBillBytes(admin: SupabaseClient, orgId: string, documentSourceId: string): Promise<BillBytes> {
  const { data, error } = await admin
    .from("document_sources")
    .select("storage_path, sha256, mime")
    .eq("org_id", orgId)
    .eq("id", documentSourceId)
    .maybeSingle();
  if (error) return { ok: false, code: "storage_failed", error: `document_sources: ${error.message}` };
  const row = data as { storage_path: string; sha256: string; mime: string } | null;
  if (!row) return { ok: false, code: "not_found", error: `document source ${documentSourceId} is not in this organization` };

  const { data: blob, error: dErr } = await admin.storage.from(DOCUMENT_BUCKET).download(row.storage_path);
  if (dErr || !blob) return { ok: false, code: "storage_failed", error: `storage: ${dErr?.message ?? "no file"}` };
  const bytes = Buffer.from(await (blob as Blob).arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== row.sha256) {
    return { ok: false, code: "hash_mismatch", error: "the stored file's SHA-256 differs from its document source's" };
  }
  return { ok: true, bytes, sha256, mime: row.mime };
}
