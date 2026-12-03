import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../../../env.js";
import { readDispatcher } from "../dispatch.js";
import { senderAssemblyFor } from "../read/assemblies.js";
import { requestRead } from "../read/requests.js";
import { intakeDriverScan, type DriverScanIntake } from "./driverScan.js";

/**
 * A driver's scanned pages, in capture order, become ONE document and its `shipping_document` read (LOAD-WIZARD-PLAN
 * D-LW1). Two callers, one pipeline: a stop's BOL or POD (`load_stop_photos`, W1) and the driver's own hazmat check
 * (`hazmat_documents`, W5). Each page is filed as a `driver_scan` source whose `origin_ref` names the driver-facing
 * row it came from — the caller's table, which the caller alone knows how to read back (`driverScanOfRead`).
 *
 * Idempotent (queue plan Q9): a page already filed is found by its bytes, the identical assembly is reused
 * (`senderAssemblyFor`), and `requestRead({ reuseDone })` returns the read already queued or done. A refusal is a
 * RESULT, never a throw — retrying a page the reader cannot take would refuse it five more times; a Storage or query
 * failure throws and is retried.
 */
export interface DriverPage {
  /** The driver-facing row: `load_stop_photos.id` or `hazmat_documents.id`. */
  id: string;
  driverId: string | null;
  bytes: () => Promise<Buffer>;
}

export type DriverPagesRead =
  | { outcome: "no_pages" }
  | { outcome: "refused"; pageId: string; refusal: Extract<DriverScanIntake, { ok: false }>["refusal"] }
  | { outcome: "not_read"; code: string; error: string }
  | { outcome: "read_requested"; assemblyId: string; readId: string; pages: number; reused: boolean };

export async function readDriverPages(
  admin: SupabaseClient, env: Env, orgId: string, pages: readonly DriverPage[], requestedBy: string,
): Promise<DriverPagesRead> {
  if (pages.length === 0) return { outcome: "no_pages" };
  const dispatchRead = readDispatcher(admin, env, orgId, requestedBy);
  const sourceIds: string[] = [];
  for (const page of pages) {
    const filed = await intakeDriverScan(admin, orgId, { photoId: page.id, driverId: page.driverId, bytes: await page.bytes(), requestedBy }, dispatchRead);
    if (!filed.ok) return { outcome: "refused", pageId: page.id, refusal: filed.refusal };
    // The same bytes posted twice under two ids are one page of the document, not two.
    if (!sourceIds.includes(filed.sourceId)) sourceIds.push(filed.sourceId);
  }
  const assembly = await senderAssemblyFor(admin, orgId, requestedBy, sourceIds);
  if ("code" in assembly) {
    if (assembly.code === "query_failed" || assembly.code === "insert_failed") throw new Error(`assembly: ${assembly.error}`);
    return { outcome: "not_read", code: assembly.code, error: assembly.error };
  }
  const read = await requestRead(admin, orgId, requestedBy, { kind: "assembly", id: assembly.assemblyId }, "shipping_document", dispatchRead, { reuseDone: true });
  if ("code" in read) throw new Error(`document read: ${read.error}`);
  return { outcome: "read_requested", assemblyId: assembly.assemblyId, readId: read.readId, pages: assembly.pageCount, reused: read.reused };
}
