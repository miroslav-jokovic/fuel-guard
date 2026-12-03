/**
 * The request bodies of the load actions, built from a queued outbox record (T1 N-17). PURE — no
 * native imports — so what the phone sends is unit-tested (handlers.ts does the network half).
 *
 * ── action_id IS THE RECORD'S OWN ID (D-MK23, cD DR-24) ──────────────────────────────────────────
 * 0661 writes each action's event WITH the id the phone sent, so a replay after a lost response finds
 * its own event and does nothing. The id is the outbox record id, not a field stored in the payload, so
 * a record queued by a build older than this one carries an action id too: the record id existed all
 * along. N-18 makes the field required on the API once every installed build sends it.
 */

/** One queued stop photo: the API fields plus the staged local file the handler uploads. */
export interface QueuedStopPhoto {
  id: string;
  slot: string;
  storage_path: string;
  captured_at?: string;
  /** W7a: a document page's declared page count (0706). */
  declared_pages?: number;
  local_uri?: string;
}

/** The record fields a body is built from: its id and its payload. */
export interface QueuedRecord {
  id: string;
  payload: unknown;
}

/** A photo as the API takes it: the staged file stays on the phone, the bytes' hash goes with it. */
function photoBody(photo: QueuedStopPhoto, sha256: string | undefined) {
  return {
    id: photo.id,
    slot: photo.slot,
    storage_path: photo.storage_path,
    ...(photo.captured_at ? { captured_at: photo.captured_at } : {}),
    ...(photo.declared_pages ? { declared_pages: photo.declared_pages } : {}),
    ...(sha256 ? { sha256 } : {}),
  };
}

/** `accept` / `decline` / `start` / `acknowledge`: the payload minus the path's load id, plus the action id. */
export function loadActionBody(record: QueuedRecord): { loadId: string | undefined; body: Record<string, unknown> } {
  const { load_id: loadId, ...rest } = (record.payload ?? {}) as Record<string, unknown> & { load_id?: string };
  return { loadId, body: { ...rest, action_id: record.id } };
}

export interface QueuedStopAction {
  load_id?: string;
  stop_id?: string;
  status?: string;
  skip_reason?: string;
  occurred_at?: string;
  /** Set on a Complete queued while its stop's Arrive was still unsent (`pendingArrival`). */
  arrived_at?: string;
  arrive_action_id?: string;
  photos?: QueuedStopPhoto[];
}

/**
 * `POST /api/me/loads/:id/stops/:stopId`. `shas` holds each uploaded photo's hex SHA-256 by photo id —
 * computed by the handler from the exact bytes it uploaded, so the hash the office keeps is of the file
 * in the bucket (0661 stores it; `stopPhotoInputSchema.sha256`).
 */
export function stopActionBody(record: QueuedRecord, shas: Readonly<Record<string, string>> = {}) {
  const p = (record.payload ?? {}) as QueuedStopAction;
  return {
    status: p.status,
    ...(p.skip_reason ? { skip_reason: p.skip_reason } : {}),
    ...(p.occurred_at ? { occurred_at: p.occurred_at } : {}),
    ...(p.arrived_at && p.arrive_action_id ? { arrived_at: p.arrived_at, arrive_action_id: p.arrive_action_id } : {}),
    action_id: record.id,
    photos: (p.photos ?? []).map((photo) => photoBody(photo, shas[photo.id])),
  };
}

/** `POST /api/me/loads/:id/stops/:stopId/photos` — a late photo; the action id rides for one outbox shape. */
export function latePhotosBody(record: QueuedRecord, shas: Readonly<Record<string, string>> = {}) {
  const p = (record.payload ?? {}) as { occurred_at?: string; photos?: QueuedStopPhoto[] };
  return {
    ...(p.occurred_at ? { occurred_at: p.occurred_at } : {}),
    action_id: record.id,
    photos: (p.photos ?? []).map((photo) => photoBody(photo, shas[photo.id])),
  };
}

/**
 * The Arrive a Complete must carry (D-MK21): the newest unsent Arrive of the same stop still in the
 * outbox. When a driver taps "I'm here" and then "Complete stop" in a dead zone, both records are
 * queued; the Complete brings the arrival time and the Arrive's own id, so McLeod gets the driver's tap
 * as the arrival rather than a guess, and when the Arrive itself lands later it replays as a no-op.
 * Delivered records are excluded: an Arrive the server already has needs no carrying.
 */
export function pendingArrival(
  records: readonly { id: string; kind: string; status: string; payload: unknown }[],
  loadId: string,
  stopId: string,
): { arrived_at: string; arrive_action_id: string } | null {
  let found: { arrived_at: string; arrive_action_id: string } | null = null;
  for (const r of records) {
    if (r.kind !== 'load_stop' || r.status === 'done') continue;
    const p = (r.payload ?? {}) as QueuedStopAction;
    if (p.load_id !== loadId || p.stop_id !== stopId || p.status !== 'arrived' || !p.occurred_at) continue;
    if (!found || p.occurred_at > found.arrived_at) found = { arrived_at: p.occurred_at, arrive_action_id: r.id };
  }
  return found;
}

/** Lower-case hex of a digest, the form `stopPhotoInputSchema.sha256` accepts. */
export function hexOf(digest: ArrayBuffer): string {
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
