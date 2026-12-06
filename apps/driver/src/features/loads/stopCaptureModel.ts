import { DOCUMENT_WAY_OUT_REASONS, isDocumentSlot, latePhotoOpen, PHOTO_SLOT_ACRONYMS, stopPhotoPath, type LoadStop } from '@silvicom/shared';

/**
 * Stop-capture view logic (Phase 3C). Pure and unit-tested — the screen holds captured photos in
 * local state until the driver completes the stop, and these helpers decide what is still outstanding,
 * whether a reason is required (D21), and how to shape the outbox photo payload.
 */

/** A photo captured this session: taken, re-encoded, staged — but not yet enqueued or uploaded. */
export interface SessionCapture {
  /** Client UUID → the load_stop_photos row PK, so a replayed sync collides and no-ops (idempotency). */
  photoId: string;
  slot: string;
  /** The processed (resized, EXIF-stripped) JPEG in the app sandbox. */
  localUri: string;
  capturedAt: string;
}

/**
 * How many pages the driver said each document has (LOAD-WIZARD-PLAN D-LW3): asked BEFORE the scanner
 * opens — "How many pages did the shipper give you?" — because counting first is what makes a driver
 * count, and the scan then needs that many. Held by the screen for the visit; a slot not in it has not
 * been asked yet.
 */
export type DeclaredPages = Readonly<Record<string, number>>;

/** Pages of `slot` the stop already holds — synced on a previous pass plus taken this session. */
export function pagesTaken(stop: Pick<LoadStop, 'photos'>, captures: readonly SessionCapture[], slot: string): number {
  return stop.photos.filter((p) => p.slot === slot).length + captures.filter((c) => c.slot === slot).length;
}

/**
 * Pages a slot needs: what the driver declared for a document, else one. A document synced before the
 * driver was ever asked (an older build, or a stop reopened later) counts as complete at one page — the
 * question is asked of a scan, not retro-fitted onto one already sent.
 */
function pagesNeeded(slot: string, declared: DeclaredPages): number {
  return isDocumentSlot(slot) ? (declared[slot] ?? 1) : 1;
}

/** Slots already satisfied — every page needed is synced on a previous pass OR captured this session. */
export function satisfiedSlots(
  stop: Pick<LoadStop, 'photos'>,
  captures: readonly SessionCapture[],
  declared: DeclaredPages = {},
): Set<string> {
  const set = new Set<string>();
  for (const slot of new Set([...stop.photos.map((p) => p.slot), ...captures.map((c) => c.slot)])) {
    if (pagesTaken(stop, captures, slot) >= pagesNeeded(slot, declared)) set.add(slot);
  }
  return set;
}

/** Required slots still short of a photo or a page — drives the checklist and the reason gate. */
export function outstandingSlots(
  stop: Pick<LoadStop, 'required_photos' | 'photos'>,
  captures: readonly SessionCapture[],
  declared: DeclaredPages = {},
): string[] {
  const have = satisfiedSlots(stop, captures, declared);
  return stop.required_photos.filter((slot) => !have.has(slot));
}

/**
 * Completing a stop with an outstanding required photo is allowed (never a dead end — D21) but the
 * driver must say why. Skipping a stop always needs a reason regardless.
 */
export function reasonRequiredToComplete(
  stop: Pick<LoadStop, 'required_photos' | 'photos'>,
  captures: readonly SessionCapture[],
  declared: DeclaredPages = {},
): boolean {
  return outstandingSlots(stop, captures, declared).length > 0;
}

/**
 * What "Complete" asks first (LOAD-WIZARD-PLAN D-LW4). A missing DOCUMENT is not waved through with a
 * free sentence: the driver picks why from the slot's way-out list, which the office reads as the stop's
 * reason ("The receiver will not sign"), and only "Something else" asks for words. Any other missing photo
 * keeps D21's free-text reason; nothing missing asks nothing.
 */
export type CompleteGate =
  | { kind: 'none' }
  | { kind: 'document'; slot: string; choices: readonly { value: string; label: string }[] }
  | { kind: 'reason' };

export function completeGate(
  stop: Pick<LoadStop, 'required_photos' | 'photos'>,
  captures: readonly SessionCapture[],
  declared: DeclaredPages = {},
): CompleteGate {
  const missing = outstandingSlots(stop, captures, declared);
  if (missing.length === 0) return { kind: 'none' };
  const document = missing.find((slot) => DOCUMENT_WAY_OUT_REASONS[slot] !== undefined);
  return document ? { kind: 'document', slot: document, choices: DOCUMENT_WAY_OUT_REASONS[document]! } : { kind: 'reason' };
}

/** What the Stop screen's pinned footer offers (Visual 2026 D-DV27, Q-DV8 a). */
export interface StopFooter {
  /**
   * The ONE amber action (D-DV5). `take` opens the capture for `slot`; `send` queues this session's
   * photos as late photos for a finished stop (D-DV30). `null` on a finished stop with nothing to add.
   */
  primary:
    | { kind: 'arrive'; label: string }
    | { kind: 'take'; label: string; slot: string; pages: number }
    | { kind: 'count'; label: string; slot: string }
    | { kind: 'complete'; label: string }
    | { kind: 'send'; label: string }
    | null;
  /** Quiet text buttons under it, in order. `complete` goes through D21's reason sheet when a photo is missing. */
  quiet: { kind: 'complete' | 'skip' | 'send'; label: string }[];
}

function slotNoun(slot: string): string {
  return PHOTO_SLOT_ACRONYMS[slot] ?? slot.replace(/_/g, ' ');
}

/**
 * The footer does one thing at a time. The V9 critiques (2026-11-22) found three ambers on one
 * Stop screen while a photo was missing — the row's glyph, the row's "Take", and a primary that read
 * "Complete · 1 photo missing", which named its own blocker and wrapped to two lines. Now:
 * - pending: "Mark arrived"; Complete stays reachable, because a driver may finish without arriving;
 * - arrived with a required photo missing: the primary takes it ("Take seal photo", "Scan BOL" for a
 *   document slot, which opens the scanner); completing anyway is the quiet "Complete without photo",
 *   which still asks D21's reason;
 * - nothing missing: "Complete stop".
 * Skip is always quiet and always asks a reason.
 *
 * A McLeod stop (`mcleod`, T1 N-17): arriving is "I'm here", and finishing without arriving is named for
 * what it does — "I already left — finish without an arrival time" — because on a McLeod stop the arrival
 * is what clears the stop in McLeod (S9), and a Complete with no Arrive sends none.
 *
 * A completed stop inside the late-photo window always offers "Add a photo" (the `other` slot) when
 * nothing required is missing: evidence found after the stop, a damaged seal seen at the next one.
 *
 * A DOCUMENT (LOAD-WIZARD-PLAN D-LW3/D-LW4): the first "Scan BOL" is a `count` — the screen asks how many
 * pages before the scanner opens — and then a `take` for the pages still missing ("Scan BOL · page 2 of
 * 3"). Its way out is named for what it is, "Can't scan the BOL", never "Complete without photo".
 */
export function stopFooter(
  stop: Pick<LoadStop, 'required_photos' | 'photos' | 'status' | 'completed_at'>,
  captures: readonly SessionCapture[],
  now: number = Date.now(),
  declared: DeclaredPages = {},
  mcleod = false,
): StopFooter {
  const missing = outstandingSlots(stop, captures, declared);
  if (stop.status === 'completed' || stop.status === 'skipped') return finishedStopFooter(stop, missing, captures, now);
  const skip = { kind: 'skip' as const, label: 'Skip stop' };
  if (stop.status === 'pending') {
    return mcleod
      ? { primary: { kind: 'arrive', label: "I'm here" }, quiet: [{ kind: 'complete', label: 'I already left — finish without an arrival time' }, skip] }
      : { primary: { kind: 'arrive', label: 'Mark arrived' }, quiet: [{ kind: 'complete', label: 'Complete stop' }, skip] };
  }
  const next = missing[0];
  if (next !== undefined) {
    const document = missing.find((slot) => DOCUMENT_WAY_OUT_REASONS[slot] !== undefined);
    const anyway = document
      ? `Can't scan the ${slotNoun(document)}`
      : missing.length === 1 ? 'Complete without photo' : `Complete without ${missing.length} photos`;
    return { primary: nextCapture(stop, captures, declared, next), quiet: [{ kind: 'complete', label: anyway }, skip] };
  }
  return { primary: { kind: 'complete', label: 'Complete stop' }, quiet: [skip] };
}

function takeLabel(slot: string): string {
  return isDocumentSlot(slot) ? `Scan ${slotNoun(slot)}` : `Take ${slotNoun(slot)} photo`;
}

/** The capture the primary opens for `slot`: ask the page count first, else the pages still missing. */
function nextCapture(
  stop: Pick<LoadStop, 'photos'>,
  captures: readonly SessionCapture[],
  declared: DeclaredPages,
  slot: string,
): Extract<StopFooter['primary'], { kind: 'take' | 'count' }> {
  const taken = pagesTaken(stop, captures, slot);
  if (isDocumentSlot(slot) && declared[slot] === undefined && taken === 0) return { kind: 'count', label: takeLabel(slot), slot };
  const needed = pagesNeeded(slot, declared);
  const label = needed > 1 ? `${takeLabel(slot)} · page ${taken + 1} of ${needed}` : takeLabel(slot);
  return { kind: 'take', label, slot, pages: Math.max(1, needed - taken) };
}

function photoCount(n: number): string {
  return n === 1 ? 'photo' : `${n} photos`;
}

/**
 * A finished stop (D-DV30, migration 0645). A completed stop missing a photo takes it LATE, inside
 * the server's window (`latePhotoOpen`): take each missing photo, then "Send photo"; sending part of
 * them is quiet. A skipped stop, a stop past the window, or one with nothing missing offers nothing,
 * because the server would refuse it — no button the server breaks.
 */
function finishedStopFooter(
  stop: Pick<LoadStop, 'status' | 'completed_at'>,
  missing: readonly string[],
  captures: readonly SessionCapture[],
  now: number,
): StopFooter {
  if (!latePhotoOpen(stop, now)) return { primary: null, quiet: [] };
  const next = missing[0];
  if (next !== undefined) {
    const quiet = captures.length > 0 ? [{ kind: 'send' as const, label: `Send ${photoCount(captures.length)} now` }] : [];
    return { primary: { kind: 'take', label: takeLabel(next), slot: next, pages: 1 }, quiet };
  }
  if (captures.length > 0) {
    return { primary: { kind: 'send', label: `Send ${photoCount(captures.length)}` }, quiet: [] };
  }
  // A skipped stop takes no late photo: 0661 refuses anything but a completed one (DL003).
  if (stop.status !== 'completed') return { primary: null, quiet: [] };
  return { primary: { kind: 'take', label: 'Add a photo', slot: 'other', pages: 1 }, quiet: [] };
}

/**
 * What McLeod says about this stop that the driver's own record does not (Q-MK3: McLeod's facts first,
 * the driver's labelled, never merged). A stop McLeod REMOVED still takes the driver's photos — the
 * server keeps them as late evidence (D-MK20) — and one McLeod DEPARTED while the driver's record is
 * open still takes them too. Null when McLeod and the driver agree, or on a manual load.
 */
export function stopMcleodNote(
  stop: Pick<LoadStop, 'status' | 'actual_departure_at' | 'mcleod_removed_at'>,
  clock: (iso: string) => string,
): string | null {
  if (stop.mcleod_removed_at) return 'Removed in McLeod — your photos still go to the office.';
  if (stop.actual_departure_at && stop.status !== 'completed' && stop.status !== 'skipped') {
    return `Dispatch has this stop done at ${clock(stop.actual_departure_at)}. You can still add your photos.`;
  }
  return null;
}

/** One photo as the outbox carries it: the API fields plus the local file the handler uploads. */
export interface StagedStopPhoto {
  id: string;
  slot: string;
  storage_path: string;
  captured_at: string;
  /** W7a: the document's declared page count, on each of its pages; absent on a photo of a thing. */
  declared_pages?: number;
  /** Filled with the STAGED uri by the hook; the handler uploads this, then drops it from the POST. */
  local_uri: string;
}

/**
 * Turn this session's captures into the outbox photo payload. `storage_path` is computed client-side
 * because the storage RLS keys on `${org}/${driver}/…` — the app must upload to exactly the path it
 * reports, and both must match the driver in the JWT (migration 0085).
 */
export function buildStopPhotos(args: {
  orgId: string;
  driverId: string;
  loadId: string;
  captures: readonly SessionCapture[];
  /** The page counts the driver gave this session (W3); sent with each page of a document (W7a). */
  declared?: DeclaredPages;
}): StagedStopPhoto[] {
  return args.captures.map((c) => {
    const pages = isDocumentSlot(c.slot) ? args.declared?.[c.slot] : undefined;
    return {
      id: c.photoId,
      slot: c.slot,
      storage_path: stopPhotoPath(args.orgId, args.driverId, args.loadId, c.photoId, 'jpg'),
      captured_at: c.capturedAt,
      ...(pages ? { declared_pages: pages } : {}),
      local_uri: c.localUri,
    };
  });
}

/**
 * Whether a document page just scanned is posted at once instead of waiting for Complete (LOAD-WIZARD-PLAN Q-LW8,
 * owner ruling 2026-12-04; migration 0716). Only when the SERVER has this stop as arrived: the stop says `arrived`
 * and no Arrive for it is still in the outbox — an Arrive still on the phone means the server has the stop pending
 * and would refuse the page (DL003), and a refused page must never be the one copy. Otherwise the page stays in the
 * session and travels with Complete, as before. Things (seal, trailer) always wait: nothing reads them early.
 */
export function postsPagesNow(stopStatus: LoadStop['status'], slot: string, arrivalUnsent: boolean): boolean {
  return isDocumentSlot(slot) && stopStatus === 'arrived' && !arrivalUnsent;
}
