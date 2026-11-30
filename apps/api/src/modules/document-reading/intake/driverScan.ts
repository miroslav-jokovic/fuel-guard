import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { INTAKE_LIMITS, type IntakeRefusalCode } from "@silvicom/shared";
import type { DispatchRead } from "../read/requests.js";
import { DOCUMENT_BUCKET, sourceObjectPath } from "../storage.js";
import { runIntake, sourceBySha } from "./intake.js";

/**
 * One page a driver scanned at a stop, filed as a reader source (LOAD-WIZARD-PLAN D-LW1, W1). The bytes
 * already sit in the loads module's `load-photos` bucket — the phone uploaded them before it posted the
 * stop — so this is `intakeStoredBytes` without the queue hop: the caller is already a background job,
 * and it needs every page's source to exist before it can assemble the document, which a dispatched
 * `document_intake` per page could not promise.
 *
 * The source carries `origin = 'driver_scan'`, `origin_ref` = the `load_stop_photos` id and the driver,
 * so the read is traced back to its stop by a join. The same bytes the org already holds (a re-sent
 * photo, or one the office also uploaded) are that source, as everywhere in the reader (D-DR12).
 *
 * No profile is named here: one stop's pages are read as ONE document, so the read is requested on the
 * assembly once every page is a source, never page by page.
 */
export type DriverScanIntake =
  | { ok: true; sourceId: string }
  | { ok: false; refusal: IntakeRefusalCode | "too_large" | "upload_failed"; error: string };

export async function intakeDriverScan(
  admin: SupabaseClient,
  orgId: string,
  input: { photoId: string; driverId: string | null; bytes: Buffer; requestedBy: string | null },
  dispatchRead: DispatchRead,
  newId: () => string = randomUUID,
): Promise<DriverScanIntake> {
  if (input.bytes.length > INTAKE_LIMITS.maxBytes) {
    return { ok: false, refusal: "too_large", error: `The page is ${input.bytes.length} bytes; the reader takes ${INTAKE_LIMITS.maxBytes}.` };
  }
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");
  const existing = await sourceBySha(admin, orgId, sha256);
  const sourceId = existing?.id ?? newId();
  if (!existing) {
    const { error } = await admin.storage
      .from(DOCUMENT_BUCKET)
      .upload(sourceObjectPath(orgId, sourceId, sha256), input.bytes, { contentType: "application/octet-stream", upsert: true });
    if (error) return { ok: false, refusal: "upload_failed", error: error.message };
  }
  const out = await runIntake(
    admin,
    orgId,
    { sourceId, sha256, profile: null, requestedBy: input.requestedBy, origin: { kind: "driver_scan", ref: input.photoId, driverId: input.driverId } },
    { dispatchRead },
  );
  if (out.outcome === "refused") return { ok: false, refusal: out.refusal, error: `The page could not be filed (${out.refusal}).` };
  return { ok: true, sourceId: out.sourceId };
}
