import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isDocumentSlot } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { dispatchJob } from "../../queue/dispatch.js";
import { intakeDriverScan, readDispatcher, requestRead, senderAssemblyFor, type DriverScanIntake } from "../document-reading/index.js";

/**
 * A driver's stop document reaches the reader (LOAD-WIZARD-PLAN D-LW1, step W1).
 *
 * Until 2026-11-29 a BOL the driver scanned at a stop was stored in `load_stop_photos` and read by
 * nothing (`origin = 'driver_scan'` was allowed by 0448 and written by no code). Now every time a stop
 * action records a DOCUMENT photo (`isDocumentSlot`), one `stop_document_read` job files each of that
 * stop slot's pages as a reader source, assembles them in the order the driver took them — one document,
 * never page by page (D-DR14) — and requests a `shipping_document` read of the assembly. The read itself
 * is the reader's: its gate (HazmatGuard + the hazmat policy's monthly token budget,
 * `shippingDocumentReadGate`) decides whether a model is called, so this adds no second budget.
 *
 * `load_stop_photos` stays the driver-facing record; the source names its photo in `origin_ref`, so
 * stop → photos → sources → assembly → read is a join (CLAUDE.md "deriving beats restating"), and no
 * link table exists to drift.
 *
 * What is NOT here yet: the checks that turn a read into "accepted / retake page n / needs a person"
 * (W4), the POD slot (W2) and the hazmat proposal (W6). Today the read is requested and stored.
 */
export const STOP_DOCUMENT_READ_JOB = "stop_document_read" as const;
const LOAD_PHOTOS_BUCKET = "load-photos";

/** One posted photo, as the stop routes receive it. */
export interface PostedPhoto {
  id: string;
  slot: string;
  /** W7a (0706): the document's declared page count, on each of its pages. */
  declared_pages?: number;
}

/**
 * Store each document page's declared page count on the row the stop function just recorded (W7a, 0706). The
 * 0661 stop functions are left as they are (0706's header says why); this runs after their 200 and BEFORE the
 * read is queued, so the read's verdict finds it. One UPDATE per distinct count — a post carries one or two
 * documents — scoped by org and by the posted ids, and a no-op on a replay that wrote it already.
 */
export async function recordDeclaredPages(admin: SupabaseClient, orgId: string, photos: readonly PostedPhoto[]): Promise<void> {
  const byCount = new Map<number, string[]>();
  for (const p of photos) {
    if (!p.declared_pages || !isDocumentSlot(p.slot)) continue;
    byCount.set(p.declared_pages, [...(byCount.get(p.declared_pages) ?? []), p.id]);
  }
  for (const [pages, ids] of byCount) {
    const { error } = await admin.from("load_stop_photos").update({ declared_pages: pages }).eq("org_id", orgId).in("id", ids);
    if (error) throw new Error(`load_stop_photos declared_pages: ${error.message}`);
  }
}

/**
 * The dedupe key for one stop slot's read job. It names the photos that triggered it, so a replay of the
 * same post is the same job, while a late page (a different photo id) queues a new one that assembles the
 * larger set. Hashed because a key with twelve UUIDs in it is unreadable in the jobs table.
 */
export function stopDocumentReadKey(stopId: string, slot: string, photoIds: readonly string[]): string {
  const digest = createHash("sha256").update([...photoIds].sort().join(",")).digest("hex").slice(0, 16);
  return `${STOP_DOCUMENT_READ_JOB}:${stopId}:${slot}:${digest}`;
}

/** The document slots among the posted photos, each with the posted photo ids it carries. */
export function documentSlotsPosted(photos: readonly PostedPhoto[]): Map<string, string[]> {
  const bySlot = new Map<string, string[]>();
  for (const p of photos) {
    if (!isDocumentSlot(p.slot)) continue;
    bySlot.set(p.slot, [...(bySlot.get(p.slot) ?? []), p.id]);
  }
  return bySlot;
}

/**
 * Queue one read job per document slot the driver just posted. Called after the stop function RECORDED
 * the photos (any 200), never before: a photo the database refused must not be read. A throw here reaches
 * the route's error responder and the phone retries the whole post, which the stop function and this
 * key both treat as a replay.
 */
export async function dispatchStopDocumentReads(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  stopId: string,
  photos: readonly PostedPhoto[],
  requestedBy: string,
): Promise<number> {
  await recordDeclaredPages(admin, orgId, photos);
  let queued = 0;
  for (const [slot, ids] of documentSlotsPosted(photos)) {
    await dispatchJob(admin, env, STOP_DOCUMENT_READ_JOB, {
      orgId,
      payload: { stopId, slot, requestedBy },
      dedupKey: stopDocumentReadKey(stopId, slot, ids),
      requestedBy,
    });
    queued += 1;
  }
  return queued;
}

export type StopDocumentReadOutcome =
  | { outcome: "no_pages"; stopId: string; slot: string }
  | { outcome: "refused"; stopId: string; slot: string; photoId: string; refusal: Extract<DriverScanIntake, { ok: false }>["refusal"] }
  | { outcome: "not_read"; stopId: string; slot: string; code: string; error: string }
  | { outcome: "read_requested"; stopId: string; slot: string; assemblyId: string; readId: string; pages: number; reused: boolean };

interface StopPhotoRow {
  id: string;
  driver_id: string | null;
  storage_path: string;
}

/**
 * The job's body. Idempotent (queue plan Q9): a page already filed is found by its bytes, the identical
 * assembly is reused (`senderAssemblyFor`), and `requestRead({ reuseDone })` returns the read already
 * queued or done. A refusal is a RESULT, never a throw — retrying a page the reader cannot take would
 * refuse it five more times; a Storage or query failure throws and is retried.
 */
export async function runStopDocumentRead(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  input: { stopId: string; slot: string; requestedBy: string },
): Promise<StopDocumentReadOutcome> {
  const { stopId, slot, requestedBy } = input;
  // Capture order: the driver scans page 1 first. `captured_at` is the phone's clock and may be missing on
  // an old build's row, so upload time and the client id break ties deterministically.
  const { data, error } = await admin
    .from("load_stop_photos").select("id, driver_id, storage_path")
    .eq("org_id", orgId).eq("stop_id", stopId).eq("slot", slot)
    .order("captured_at", { ascending: true, nullsFirst: false })
    .order("uploaded_at", { ascending: true })
    .order("id", { ascending: true });
  if (error) throw new Error(`load_stop_photos: ${error.message}`);
  const photos = (data ?? []) as StopPhotoRow[];
  if (photos.length === 0) return { outcome: "no_pages", stopId, slot };

  const dispatchRead = readDispatcher(admin, env, orgId, requestedBy);
  const sourceIds: string[] = [];
  for (const photo of photos) {
    const { data: blob, error: dErr } = await admin.storage.from(LOAD_PHOTOS_BUCKET).download(photo.storage_path);
    if (dErr || !blob) throw new Error(`storage ${photo.storage_path}: ${dErr?.message ?? "no object"}`);
    const filed = await intakeDriverScan(
      admin,
      orgId,
      { photoId: photo.id, driverId: photo.driver_id, bytes: Buffer.from(await blob.arrayBuffer()), requestedBy },
      dispatchRead,
    );
    if (!filed.ok) return { outcome: "refused", stopId, slot, photoId: photo.id, refusal: filed.refusal };
    // The same bytes posted twice under two photo ids are one page of the document, not two.
    if (!sourceIds.includes(filed.sourceId)) sourceIds.push(filed.sourceId);
  }

  const assembly = await senderAssemblyFor(admin, orgId, requestedBy, sourceIds);
  if ("code" in assembly) {
    if (assembly.code === "query_failed" || assembly.code === "insert_failed") throw new Error(`assembly: ${assembly.error}`);
    return { outcome: "not_read", stopId, slot, code: assembly.code, error: assembly.error };
  }
  const read = await requestRead(admin, orgId, requestedBy, { kind: "assembly", id: assembly.assemblyId }, "shipping_document", dispatchRead, { reuseDone: true });
  if ("code" in read) throw new Error(`document read: ${read.error}`);
  return { outcome: "read_requested", stopId, slot, assemblyId: assembly.assemblyId, readId: read.readId, pages: assembly.pageCount, reused: read.reused };
}
