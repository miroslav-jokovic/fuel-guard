import { describe, expect, it } from 'vitest';
import type { LoadStop, LoadStopPhoto } from '@silvicom/shared';
import {
  buildStopPhotos,
  completeGate,
  pagesTaken,
  outstandingSlots,
  reasonRequiredToComplete,
  satisfiedSlots,
  stopFooter,
  stopMcleodNote,
  type SessionCapture,
  postsPagesNow,
} from '@/features/loads/stopCaptureModel';

function cap(slot: string, over: Partial<SessionCapture> = {}): SessionCapture {
  return {
    photoId: `id-${slot}`,
    slot,
    localUri: `file:///tmp/${slot}.jpg`,
    capturedAt: '2026-07-28T12:00:00Z',
    ...over,
  };
}

function photo(slot: string): LoadStopPhoto {
  return { id: `ph-${slot}`, slot, storage_path: `p/${slot}.jpg`, captured_at: null, uploaded_at: '2026-01-01T00:00:00Z' };
}

function stop(required: string[], photos: LoadStopPhoto[] = []): Pick<LoadStop, 'required_photos' | 'photos'> {
  return { required_photos: required, photos };
}

describe('satisfiedSlots', () => {
  it('unions server photos and this-session captures', () => {
    const s = satisfiedSlots(stop([], [photo('bol')]), [cap('seal')]);
    expect([...s].sort()).toEqual(['bol', 'seal']);
  });
});

describe('outstandingSlots', () => {
  it('lists required slots with no photo from either source', () => {
    expect(outstandingSlots(stop(['bol', 'seal', 'trailer'], [photo('bol')]), [cap('seal')])).toEqual(['trailer']);
  });
  it('is empty when every required slot is covered', () => {
    expect(outstandingSlots(stop(['bol'], [photo('bol')]), [])).toEqual([]);
  });
  it('ignores captures for slots that are not required', () => {
    expect(outstandingSlots(stop(['bol'], []), [cap('bol'), cap('other')])).toEqual([]);
  });
});

describe('reasonRequiredToComplete (D21)', () => {
  it('requires a reason when a required slot is still missing', () => {
    expect(reasonRequiredToComplete(stop(['bol', 'seal'], []), [cap('bol')])).toBe(true);
  });
  it('does not require a reason when all required slots are covered', () => {
    expect(reasonRequiredToComplete(stop(['bol'], []), [cap('bol')])).toBe(false);
  });
  it('does not require a reason when the stop has no required photos', () => {
    expect(reasonRequiredToComplete(stop([], []), [])).toBe(false);
  });
});

describe('buildStopPhotos', () => {
  it('maps a capture to the RLS-scoped storage path, keeping the client UUID as the row id', () => {
    const photos = buildStopPhotos({
      orgId: 'org1',
      driverId: 'drv1',
      loadId: 'load1',
      captures: [cap('bol', { photoId: 'p1', localUri: 'file:///a.jpg', capturedAt: '2026-07-28T00:00:00Z' })],
    });
    expect(photos).toEqual([
      {
        id: 'p1',
        slot: 'bol',
        storage_path: 'org1/drv1/load1/p1.jpg',
        captured_at: '2026-07-28T00:00:00Z',
        local_uri: 'file:///a.jpg',
      },
    ]);
  });
  it('sends the declared page count with each page of a document, never with a photo of a thing (W7a)', () => {
    const photos = buildStopPhotos({
      orgId: 'o', driverId: 'd', loadId: 'l',
      captures: [cap('bol', { photoId: 'p1' }), cap('bol', { photoId: 'p2' }), cap('trailer', { photoId: 'p3' })],
      declared: { bol: 2, trailer: 4 },
    });
    expect(photos.map((p) => p.declared_pages)).toEqual([2, 2, undefined]);
    expect(buildStopPhotos({ orgId: 'o', driverId: 'd', loadId: 'l', captures: [cap('bol', { photoId: 'p1' })] })[0]).not.toHaveProperty('declared_pages');
  });
  it('is empty for no captures (a plain arrive or skip)', () => {
    expect(buildStopPhotos({ orgId: 'o', driverId: 'd', loadId: 'l', captures: [] })).toEqual([]);
  });
});

describe('stopFooter (D-DV27, Q-DV8 a)', () => {
  const at = (status: LoadStop['status'], required: string[], photos: LoadStopPhoto[] = [], completed_at: string | null = null) => ({ status, required_photos: required, photos, completed_at });

  it('offers arrival first, with completing reachable quietly', () => {
    expect(stopFooter(at('pending', ['seal']), [])).toEqual({
      primary: { kind: 'arrive', label: 'Mark arrived' },
      quiet: [{ kind: 'complete', label: 'Complete stop' }, { kind: 'skip', label: 'Skip stop' }],
    });
  });

  it('once arrived, the one primary takes the missing photo instead of naming it as a blocker', () => {
    const footer = stopFooter(at('arrived', ['seal', 'trailer']), []);
    expect(footer.primary).toEqual({ kind: 'take', label: 'Take seal photo', slot: 'seal', pages: 1 });
    expect(footer.quiet[0]).toEqual({ kind: 'complete', label: 'Complete without 2 photos' });
    expect(footer.primary?.label).not.toMatch(/missing/);
  });

  it('scans a document slot rather than photographing it', () => {
    expect(stopFooter(at('arrived', ['bol']), []).primary).toEqual({ kind: 'count', label: 'Scan BOL', slot: 'bol' });
    expect(stopFooter(at('arrived', ['pod']), []).primary).toEqual({ kind: 'count', label: 'Scan POD', slot: 'pod' });
  });

  it('moves to the next missing photo as each is taken, then to Complete', () => {
    const required = ['seal', 'trailer'];
    expect(stopFooter(at('arrived', required), [cap('seal')]).primary).toEqual({ kind: 'take', label: 'Take trailer photo', slot: 'trailer', pages: 1 });
    expect(stopFooter(at('arrived', required), [cap('seal')]).quiet[0]?.label).toBe('Complete without photo');
    expect(stopFooter(at('arrived', required, [photo('trailer')]), [cap('seal')])).toEqual({
      primary: { kind: 'complete', label: 'Complete stop' },
      quiet: [{ kind: 'skip', label: 'Skip stop' }],
    });
  });

  it('completes a stop that needs no photos', () => {
    expect(stopFooter(at('arrived', []), []).primary?.kind).toBe('complete');
  });
});

describe('stopFooter on a finished stop (D-DV30, late photos)', () => {
  const NOW = Date.parse('2026-11-24T18:00:00Z');
  const done = (status: LoadStop['status'], required: string[], completedAt: string, photos: LoadStopPhoto[] = []) =>
    ({ status, required_photos: required, photos, completed_at: completedAt });

  it('takes a missing photo late, then sends it, inside the window', () => {
    const stop = done('completed', ['seal'], '2026-11-24T09:00:00Z');
    expect(stopFooter(stop, [], NOW)).toEqual({ primary: { kind: 'take', label: 'Take seal photo', slot: 'seal', pages: 1 }, quiet: [] });
    expect(stopFooter(stop, [cap('seal')], NOW)).toEqual({ primary: { kind: 'send', label: 'Send photo' }, quiet: [] });
  });

  it('lets part of them go now, quietly, while another is still missing', () => {
    const stop = done('completed', ['seal', 'bol'], '2026-11-24T09:00:00Z');
    expect(stopFooter(stop, [cap('seal')], NOW)).toEqual({
      primary: { kind: 'take', label: 'Scan BOL', slot: 'bol', pages: 1 },
      quiet: [{ kind: 'send', label: 'Send photo now' }],
    });
  });

  it('offers nothing the server would refuse: past the window or a skipped stop', () => {
    expect(stopFooter(done('completed', ['seal'], '2026-11-09T09:00:00Z'), [], NOW)).toEqual({ primary: null, quiet: [] });
    expect(stopFooter(done('skipped', ['seal'], '2026-11-24T09:00:00Z'), [], NOW)).toEqual({ primary: null, quiet: [] });
  });

  // T1 N-17: evidence found after the stop still has a way in, inside 0661's 14-day window; Skip is gone.
  it('a finished stop offers Add photos and hides Skip', () => {
    const footer = stopFooter(done('completed', ['seal'], '2026-11-24T09:00:00Z', [photo('seal')]), [], NOW);
    expect(footer).toEqual({ primary: { kind: 'take', label: 'Add a photo', slot: 'other', pages: 1 }, quiet: [] });
    expect(footer.quiet.some((q) => q.kind === 'skip')).toBe(false);
    expect(stopFooter(done('completed', [], '2026-11-24T09:00:00Z'), [cap('other')], NOW).primary).toEqual({ kind: 'send', label: 'Send photo' });
  });
});

describe('a document counted, scanned to the last page, and its way out (LOAD-WIZARD-PLAN D-LW3/D-LW4)', () => {
  const at = (required: string[], photos: LoadStopPhoto[] = []) => ({ status: 'arrived' as const, required_photos: required, photos, completed_at: null });
  const page = (n: number) => cap('bol', { photoId: `bol-${n}` });

  it('asks how many pages first, then scans the pages still missing, and only then offers Complete', () => {
    const s = at(['bol']);
    expect(stopFooter(s, [], 0, {}).primary).toEqual({ kind: 'count', label: 'Scan BOL', slot: 'bol' });
    expect(stopFooter(s, [], 0, { bol: 3 }).primary).toEqual({ kind: 'take', label: 'Scan BOL · page 1 of 3', slot: 'bol', pages: 3 });
    expect(stopFooter(s, [page(1)], 0, { bol: 3 }).primary).toEqual({ kind: 'take', label: 'Scan BOL · page 2 of 3', slot: 'bol', pages: 2 });
    expect(stopFooter(s, [page(1), page(2), page(3)], 0, { bol: 3 }).primary).toEqual({ kind: 'complete', label: 'Complete stop' });
    expect(stopFooter(s, [], 0, { bol: 1 }).primary).toEqual({ kind: 'take', label: 'Scan BOL', slot: 'bol', pages: 1 });
  });

  it('holds a document short of its declared pages as outstanding, and counts synced pages with this session', () => {
    expect(outstandingSlots(at(['bol']), [page(1)], { bol: 2 })).toEqual(['bol']);
    expect(outstandingSlots(at(['bol'], [photo('bol')]), [page(2)], { bol: 2 })).toEqual([]);
    expect(pagesTaken(at(['bol'], [photo('bol')]), [page(2)], 'bol')).toBe(2);
    // Sent before the driver was ever asked: one page is the document, not a gap.
    expect(outstandingSlots(at(['bol'], [photo('bol')]), [], {})).toEqual([]);
  });

  it("names the way out for what it is, and Complete offers the document's reasons, not a free sentence", () => {
    expect(stopFooter(at(['bol']), [], 0, {}).quiet[0]).toEqual({ kind: 'complete', label: "Can't scan the BOL" });
    expect(stopFooter(at(['pod']), [], 0, {}).quiet[0]).toEqual({ kind: 'complete', label: "Can't scan the POD" });
    const gate = completeGate(at(['pod']), []);
    expect(gate).toMatchObject({ kind: 'document', slot: 'pod' });
    expect(gate.kind === 'document' && gate.choices.map((c) => c.label)).toContain('The receiver will not sign');
    expect(completeGate(at(['seal']), [])).toEqual({ kind: 'reason' });
    expect(completeGate(at(['bol']), [page(1)], { bol: 1 })).toEqual({ kind: 'none' });
    expect(completeGate(at(['bol']), [page(1)], { bol: 2 })).toMatchObject({ kind: 'document', slot: 'bol' });
  });
});

describe('a McLeod stop (T1 N-17)', () => {
  const pending = { status: 'pending' as const, required_photos: ['bol'], photos: [], completed_at: null };

  it("a McLeod stop offers I'm here before Complete", () => {
    expect(stopFooter(pending, [], Date.now(), {}, true)).toEqual({
      primary: { kind: 'arrive', label: "I'm here" },
      quiet: [{ kind: 'complete', label: 'I already left — finish without an arrival time' }, { kind: 'skip', label: 'Skip stop' }],
    });
    // A manual stop keeps its words.
    expect(stopFooter(pending, []).primary).toEqual({ kind: 'arrive', label: 'Mark arrived' });
  });

  it("says what McLeod has that the driver's record does not", () => {
    const clock = () => '09:15';
    const s = (over: object) => ({ status: 'pending' as const, actual_departure_at: null, mcleod_removed_at: null, ...over });
    expect(stopMcleodNote(s({ actual_departure_at: '2026-12-02T09:15:00Z' }), clock)).toBe('Dispatch has this stop done at 09:15. You can still add your photos.');
    expect(stopMcleodNote(s({ mcleod_removed_at: '2026-12-02T09:15:00Z' }), clock)).toBe('Removed in McLeod — your photos still go to the office.');
    expect(stopMcleodNote(s({ status: 'completed', actual_departure_at: '2026-12-02T09:15:00Z' }), clock)).toBeNull();
    expect(stopMcleodNote(s({}), clock)).toBeNull();
  });
});

describe('postsPagesNow (Q-LW8, 0716)', () => {
  it('posts a BOL page at once on a stop the server has as arrived', () => {
    expect(postsPagesNow('arrived', 'bol', false)).toBe(true);
  });
  it('holds the page for Complete while the Arrive is still on the phone, or before arriving', () => {
    expect(postsPagesNow('arrived', 'bol', true)).toBe(false);
    expect(postsPagesNow('pending', 'bol', false)).toBe(false);
  });
  it('never posts a photo of a thing early: nothing reads it', () => {
    expect(postsPagesNow('arrived', 'seal', false)).toBe(false);
  });
});
