import { File } from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import { apiFetch } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import { isUnmetered } from '@/lib/connectivity';
import { DeferredWork, registerHandler, SyncError } from './sync';
import { queuedRegisters, type RegisterBody } from '@/features/hazmat/hazmatCaptureModel';
import { driverDocumentSubmitBody, uploadAlreadyThere } from './driverDocumentBody';
import { hexOf, latePhotosBody, loadActionBody, stopActionBody, type QueuedStopAction, type QueuedStopPhoto } from './loadActionBodies';

/**
 * Handler registry. Each feature owns the delivery of its own outbox `kind`; the engine only
 * schedules. Every handler must be safe to replay — the server side is idempotent on the client
 * UUIDs these payloads carry (migrations 0086/0087), so a double drain is a no-op rather than a
 * duplicate shift or a double-posted photo.
 *
 * A 409 is deliberately NOT transient (see `policy.isTransient`): it means the world moved on —
 * someone took the truck, dispatch pulled the load — so the record goes to the dead-letter list and
 * surfaces in **Needs attention** instead of retrying forever against a decision that will not change.
 */
export const DEV_PING_KIND = 'dev_ping';

export const SHIFT_START_KIND = 'shift_start';
export const SHIFT_EQUIPMENT_KIND = 'shift_equipment';
export const SHIFT_END_KIND = 'shift_end';
/** "Refer a driver" (DF-19, S8h): a name and number for recruiting; the record id is the lead's key, so a replay is one lead. */
export const DRIVER_REFERRAL_KIND = 'driver_referral';
/** "Report a breakdown" (S8a): the record id rides in the case's event, so a resend is one report. */
export const BREAKDOWN_REPORT_KIND = 'breakdown_report';
/** "Send my med card / CDL" (DF-14, S8g DOC3): one photo to Safety's review queue; the record id is the review row's id. */
export const DRIVER_DOCUMENT_KIND = 'driver_document';

export const LOAD_ACCEPT_KIND = 'load_accept';
export const LOAD_DECLINE_KIND = 'load_decline';
export const LOAD_START_KIND = 'load_start';
/** "Got it" on a McLeod load the office sent (T1 N-17, DF-2; 0661 `driver_acknowledge_load`). */
export const LOAD_ACK_KIND = 'load_ack';
/** "Running late" at a stop not reached yet (DF-10, S8d; 0711 `driver_report_late`). */
export const LOAD_LATE_KIND = 'load_late';
export const LOAD_STOP_KIND = 'load_stop';
/** A late photo for a finished stop (D-DV30, migration 0645): photos only, the stop is not moved. */
export const LOAD_STOP_PHOTOS_KIND = 'load_stop_photos';

export const HAZMAT_CAPTURE_KIND = 'hazmat_capture';

export const MESSAGE_THREAD_KIND = 'message_thread_create';
export const MESSAGE_SEND_KIND = 'message_send';

/** Storage bucket for proof-of-work photos (migration 0085) — private, path-scoped by org+driver. */
const LOAD_PHOTOS_BUCKET = 'load-photos';

const SHIFT_KEYS = [['me', 'shift'], ['me', 'equipment']] as const;
const LOAD_KEYS = [['me', 'loads']] as const;

/** POST a payload and turn a failure into a SyncError the engine can classify. */
async function post(path: string, body: unknown): Promise<void> {
  const res = await apiFetch(path, { method: 'POST', body });
  if (!res.ok) {
    throw new SyncError(res.error?.message ?? 'Sync failed', res.status, res.retryAfterMs, res.error?.code);
  }
}

/**
 * Load transitions all take `{ load_id, … }`; the id picks the path, the rest is the body, and the
 * record's own id is the action id (`loadActionBody`, D-MK23).
 */
function loadHandler(suffix: string) {
  return {
    invalidates: LOAD_KEYS,
    run: async (record: { id: string; payload: unknown }) => {
      const { loadId, body } = loadActionBody(record);
      if (!loadId) throw new SyncError('Queued load action is missing its load id', 422);
      await post(`/api/me/loads/${loadId}/${suffix}`, body);
    },
  };
}

/**
 * Upload one staged photo to Storage. A retry after a prior success hits "already exists" — which is
 * success, not failure, since the storage RLS grants a driver INSERT only (no overwrite) and the row
 * is keyed by the same client UUID either way. Any other error is thrown so the record retries.
 */
async function uploadStopPhoto(photo: QueuedStopPhoto): Promise<string | undefined> {
  if (!photo.local_uri) return undefined; // nothing staged (e.g. a plain arrive/skip)
  const bytes = await new File(photo.local_uri).arrayBuffer();
  // The hash of the bytes this call uploads (T1 N-17): the staged file is what the bucket holds, and a
  // replay reads the same staged file, so the hash the office keeps is always of the stored object.
  const sha256 = hexOf(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes));
  const { error } = await supabase.storage
    .from(LOAD_PHOTOS_BUCKET)
    .upload(photo.storage_path, bytes, { contentType: 'image/jpeg', upsert: false });
  if (error) {
    const message = (error as { message?: string }).message ?? '';
    const statusCode = (error as { statusCode?: string }).statusCode;
    if (statusCode === '409' || /exist|duplicate/i.test(message)) return sha256; // already uploaded — idempotent
    throw new SyncError(`Photo upload failed: ${message || 'unknown storage error'}`);
  }
  return sha256;
}

/** Upload every staged photo in order and return each one's hash by photo id. */
async function uploadStopPhotos(photos: readonly QueuedStopPhoto[]): Promise<Record<string, string>> {
  const shas: Record<string, string> = {};
  for (const photo of photos) {
    const sha = await uploadStopPhoto(photo);
    if (sha) shas[photo.id] = sha;
  }
  return shas;
}

/**
 * A driver's own paper (DF-14, Q-DA4): register the photo with the reader, PUT its bytes to the signed URL, then send
 * it for review under the record's id. Every step is replay-safe — the register answers `duplicate` for bytes the
 * org already holds, a PUT that meets its own earlier upload is success (as for stop photos above), and the submit
 * is keyed by the record id (DOC1: a resend is the same review row).
 */
async function sendDriverDocument(record: { id: string; payload: unknown; fileUris: readonly string[] }): Promise<void> {
  const uri = record.fileUris[0];
  if (!uri) throw new SyncError('Queued document is missing its photo', 422);
  const bytes = await new File(uri).arrayBuffer();
  const sha256 = hexOf(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes));
  const reg = await apiFetch<{ sourceId: string; uploadUrl: string | null; duplicate: boolean }>('/api/me/documents/uploads', {
    method: 'POST',
    body: { mime: 'image/jpeg', byteSize: bytes.byteLength, sha256 },
  });
  if (!reg.ok || !reg.data) throw new SyncError(reg.error?.message ?? 'Could not start the upload', reg.status, reg.retryAfterMs, reg.error?.code);
  const body = driverDocumentSubmitBody(record, reg.data.sourceId, sha256);
  if (!body) throw new SyncError('Queued document is malformed', 422);
  if (!reg.data.duplicate && reg.data.uploadUrl) {
    const put = await fetch(reg.data.uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: bytes });
    if (!put.ok && !uploadAlreadyThere(put.status, await put.text().catch(() => ''))) {
      throw new SyncError(`Photo upload failed (${put.status})`);
    }
  }
  await post('/api/me/documents', body);
}

export function registerSyncHandlers(): void {
  registerHandler(DEV_PING_KIND, {
    invalidates: [['me', 'driver']],
    run: async () => {
      const res = await apiFetch('/api/me/driver');
      if (!res.ok) {
        throw new SyncError(res.error?.message ?? 'Ping failed', res.status);
      }
    },
  });

  // ── Duty sessions (D43/D44) ────────────────────────────────────────────────
  // `shift_start` invalidates the equipment list too: whoever the driver just took a unit from needs
  // to disappear from their own picker, and the next driver needs to see it held.
  registerHandler(SHIFT_START_KIND, {
    invalidates: SHIFT_KEYS,
    run: (record) => post('/api/me/shift/start', record.payload),
  });
  registerHandler(SHIFT_EQUIPMENT_KIND, {
    invalidates: SHIFT_KEYS,
    run: (record) => post('/api/me/shift/equipment', record.payload),
  });
  registerHandler(SHIFT_END_KIND, {
    invalidates: SHIFT_KEYS,
    run: (record) => post('/api/me/shift/end', record.payload),
  });
  registerHandler(BREAKDOWN_REPORT_KIND, {
    invalidates: [['me', 'breakdown-units']],
    run: (record) => post('/api/me/breakdowns', { ...(record.payload as object), action_id: record.id }),
  });
  registerHandler(DRIVER_DOCUMENT_KIND, { run: sendDriverDocument });
  registerHandler(DRIVER_REFERRAL_KIND, {
    run: (record) => post('/api/me/referrals', { ...(record.payload as object), action_id: record.id }),
  });

  // ── Loads (D45/D46) ────────────────────────────────────────────────────────
  registerHandler(LOAD_ACCEPT_KIND, loadHandler('accept'));
  registerHandler(LOAD_DECLINE_KIND, loadHandler('decline'));
  registerHandler(LOAD_START_KIND, loadHandler('start'));
  registerHandler(LOAD_ACK_KIND, loadHandler('acknowledge'));
  registerHandler(LOAD_LATE_KIND, loadHandler('late'));

  // ── Stop capture (D21, migration 0087) ─────────────────────────────────────
  // Bytes BEFORE the POST: the API records each photo's storage_path, so the object must already be
  // in the bucket or the metadata would point at nothing. Both steps are idempotent, so a retry after
  // a partial success re-uploads (→ "already exists", ignored) and re-POSTs (→ on-conflict-do-nothing).
  registerHandler(LOAD_STOP_KIND, {
    invalidates: LOAD_KEYS,
    run: async (record) => {
      const payload = (record.payload ?? {}) as QueuedStopAction;
      if (!payload.load_id || !payload.stop_id || !payload.status) {
        throw new SyncError('Queued stop action is malformed', 422);
      }
      const shas = await uploadStopPhotos(payload.photos ?? []);
      await post(`/api/me/loads/${payload.load_id}/stops/${payload.stop_id}`, stopActionBody(record, shas));
    },
  });

  // A late photo for a stop already finished (D-DV30). Same order and the same idempotency as a
  // completion: bytes first, then the record, both keyed by the client UUIDs, so a replay is free.
  registerHandler(LOAD_STOP_PHOTOS_KIND, {
    invalidates: LOAD_KEYS,
    run: async (record) => {
      const payload = (record.payload ?? {}) as {
        load_id?: string;
        stop_id?: string;
        occurred_at?: string;
        photos?: QueuedStopPhoto[];
      };
      const photos = payload.photos ?? [];
      if (!payload.load_id || !payload.stop_id || photos.length === 0) {
        throw new SyncError('Queued late photo is malformed', 422);
      }
      const shas = await uploadStopPhotos(photos);
      await post(`/api/me/loads/${payload.load_id}/stops/${payload.stop_id}/photos`, latePhotosBody(record, shas));
    },
  });

  // ── Messages (Phase 7, D54) ────────────────────────────────────────────────
  // Both write paths are replay-safe on their client UUIDs: a re-drained thread-create finds the
  // existing thread and no-ops (the service checks the id first); a re-drained send collides on the
  // message PK. A reply typed in a dead zone therefore lands exactly once, whenever signal returns.
  registerHandler(MESSAGE_THREAD_KIND, {
    invalidates: [['me', 'messages']],
    run: (record) => post('/api/messages', record.payload),
  });
  registerHandler(MESSAGE_SEND_KIND, {
    invalidates: [['me', 'messages']],
    run: async (record) => {
      const p = (record.payload ?? {}) as { thread_id?: string; message_id?: string; body?: string; occurred_at?: string };
      if (!p.thread_id || !p.message_id || !p.body) {
        throw new SyncError('Queued message is malformed', 422);
      }
      await post(`/api/messages/${p.thread_id}/messages`, {
        message_id: p.message_id,
        body: p.body,
        ...(p.occurred_at ? { occurred_at: p.occurred_at } : {}),
      });
    },
  });

/**
 * Put one staged file at a storage key, treating "already there" as done.
 *
 * Driver-scoped RLS on the `hazmat` bucket (0092). The bucket denies overwrite and every key is
 * derived from a client-generated UUID, so a re-drained record collides with its own earlier upload
 * — which is exactly what makes a replay a no-op instead of a duplicate. Anything else is a real
 * failure and is thrown, so the record stays queued and retries.
 *
 * Extracted at Phase 4b because a page can now carry two artifacts, and the second one is the
 * untouched original: a copy-pasted upload block is where the two would quietly drift apart on error
 * handling, which is the difference between "the original is still queued" and "the original is
 * gone and nobody said so".
 */
async function putObject(localUri: string, storagePath: string, contentType: string): Promise<void> {
  const bytes = await new File(localUri).arrayBuffer();
  const { error } = await supabase.storage
    .from('hazmat')
    .upload(storagePath, bytes, { contentType, upsert: false });
  if (!error) return;
  const message = (error as { message?: string }).message ?? '';
  const statusCode = (error as { statusCode?: string }).statusCode;
  if (statusCode !== '409' && !/exist|duplicate/i.test(message)) {
    throw new SyncError(`BOL upload failed: ${message || 'unknown storage error'}`);
  }
}

  // ── Hazmat driver capture (M6) ─────────────────────────────────────────────
  // The whole capture is ONE queued item, replay-safe end to end (client-UUID PKs → idempotent create +
  // register + submit; storage upload treats "already exists" as success). Offline capture drains on
  // reconnect with no double-post (M6.2). Every step is idempotent, so a re-drain of a delivered capture
  // just no-ops rather than double-posting.
  registerHandler(HAZMAT_CAPTURE_KIND, {
    invalidates: [['me', 'hazmat']],
    run: async (record) => {
      const p = (record.payload ?? {}) as {
        loadId?: string;
        create?: { id: string };
        /** Since multi-page (plan Step 1.2). One entry per page. */
        registers?: RegisterBody[];
        /** The pre-multi-page shape. See the comment below — this is not dead code. */
        register?: RegisterBody;
        /** Since Phase 4b. Which staged files each register uploads, aligned by index with it. */
        uploads?: { archiveUri: string; originalUri?: string }[];
      };
      // A record queued by an older build carries `register`; one queued by this build carries
      // `registers`. Both must drain, because the outbox survives an app update: a driver who scanned
      // offline on Friday and updated over the weekend has a Friday-shaped record on disk, and
      // rejecting it would throw away work that exists nowhere else — the cardinal sin this whole
      // subsystem is built to avoid. The legacy branch can be deleted once no device can still hold
      // one; until somebody can say that with evidence, it stays.
      const registers = queuedRegisters(p);
      if (!p.loadId || !p.create || registers.length === 0) {
        throw new SyncError('Queued hazmat capture is malformed', 422);
      }

      // 1) create the driver's own load (idempotent)
      await post('/api/me/hazmat/loads', p.create);

      let deferredOriginals = 0;

      // 2+3) register each page and upload its bytes BEFORE any submit, so the extraction never runs
      //      against a partially uploaded document. Sequential rather than parallel: the server caps
      //      pages at MAX_BOL_PAGES and counts existing rows to enforce it, so concurrent registers
      //      would race that count.
      for (const [index, reg] of registers.entries()) {
        const registered = await apiFetch<{
          documentId: string;
          storagePath: string;
          original?: { storagePath: string };
        }>(`/api/me/hazmat/loads/${p.loadId}/documents`, { method: 'POST', body: reg });
        if (!registered.ok || !registered.data) {
          throw new SyncError(registered.error?.message ?? 'Document register failed', registered.status);
        }

        // Which staged files this page uploads. `p.uploads` is authoritative from Phase 4b, where a
        // page can carry two artifacts and positional alignment with a flat `fileUris` stopped being
        // able to express that. A record queued by an older build has no `uploads`, and its
        // `fileUris` IS one-per-page — so the fallback is correct rather than approximate, and it
        // drains a Friday capture that met a weekend update instead of throwing away work that
        // exists nowhere else.
        const upload: { archiveUri?: string; originalUri?: string } =
          p.uploads?.[index] ?? { archiveUri: record.fileUris[index] };
        if (!upload.archiveUri) continue;
        await putObject(upload.archiveUri, registered.data.storagePath, reg.contentType);

        // The untouched ORIGINAL of record (D-SCAN6/D-SCAN11). Uploaded only when the server signed a
        // path for it — which it does exactly when this register declared one — so a client and a
        // server that disagree about whether a page has an original upload nothing rather than
        // guessing a key.
        //
        // ⚠ And only on an unmetered connection. A VisionKit page is ~2-4 MB, so a three-page bill of
        // lading is ~12 MB of ORIGINALS on top of the archive that already went — over a driver's own
        // cellular plan, for bytes nothing reads until somebody disputes the load. `isUnmetered()`
        // is checked per page rather than once for the record: a ten-page scan can straddle a Wi-Fi
        // transition, and a page that CAN go now should.
        if (upload.originalUri && registered.data.original) {
          if (await isUnmetered()) {
            await putObject(upload.originalUri, registered.data.original.storagePath, 'image/jpeg');
          } else {
            deferredOriginals += 1;
          }
        }
      }

      // 4) submit → analyze, ONCE, after every page has landed (idempotent; an already-submitted load
      //    returns the latest run, not a 409). Submitting per page would start the extraction against
      //    an incomplete document and produce a confident verdict on a document nobody sent.
      //
      //    ⚠ This runs BEFORE the deferral below, and the order is the point: the document reader reads
      //    the ARCHIVE at `storage_path` (LOAD-WIZARD-PLAN W5), which is already up, so a driver's hazmat verdict must not wait
      //    for an evidentiary original that nothing in the analysis path reads. Deferring the submit
      //    too would mean a load sitting unanalysed until the truck found Wi-Fi.
      await post(`/api/me/hazmat/loads/${p.loadId}/submit`, {});

      // 5) The record is not delivered until its originals are. Thrown last, so everything above has
      //    already happened and the next attempt replays it idempotently. `DeferredWork` does not
      //    count against MAX_ATTEMPTS and cannot dead-letter — a week on cellular must not turn a
      //    completed capture into "needs attention" — and it keeps the staged files, which for the
      //    original is the only copy that exists.
      if (deferredOriginals > 0) {
        throw new DeferredWork(
          `Waiting for Wi-Fi to upload ${deferredOriginals} original page${deferredOriginals === 1 ? '' : 's'}`,
        );
      }
    },
  });
}
