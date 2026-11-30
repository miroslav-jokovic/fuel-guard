import { describe, expect, it } from 'vitest';
import type { LoadStop, LoadStopPhoto } from '@silvicom/shared';
import {
  buildStopPhotos,
  outstandingSlots,
  reasonRequiredToComplete,
  satisfiedSlots,
  stopFooter,
  type SessionCapture,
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
    expect(footer.primary).toEqual({ kind: 'take', label: 'Take seal photo', slot: 'seal' });
    expect(footer.quiet[0]).toEqual({ kind: 'complete', label: 'Complete without 2 photos' });
    expect(footer.primary?.label).not.toMatch(/missing/);
  });

  it('scans a document slot rather than photographing it', () => {
    expect(stopFooter(at('arrived', ['bol']), []).primary).toEqual({ kind: 'take', label: 'Scan BOL', slot: 'bol' });
    expect(stopFooter(at('arrived', ['pod']), []).primary).toEqual({ kind: 'take', label: 'Scan POD', slot: 'pod' });
  });

  it('moves to the next missing photo as each is taken, then to Complete', () => {
    const required = ['seal', 'trailer'];
    expect(stopFooter(at('arrived', required), [cap('seal')]).primary).toEqual({ kind: 'take', label: 'Take trailer photo', slot: 'trailer' });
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
    expect(stopFooter(stop, [], NOW)).toEqual({ primary: { kind: 'take', label: 'Take seal photo', slot: 'seal' }, quiet: [] });
    expect(stopFooter(stop, [cap('seal')], NOW)).toEqual({ primary: { kind: 'send', label: 'Send photo' }, quiet: [] });
  });

  it('lets part of them go now, quietly, while another is still missing', () => {
    const stop = done('completed', ['seal', 'bol'], '2026-11-24T09:00:00Z');
    expect(stopFooter(stop, [cap('seal')], NOW)).toEqual({
      primary: { kind: 'take', label: 'Scan BOL', slot: 'bol' },
      quiet: [{ kind: 'send', label: 'Send photo now' }],
    });
  });

  it('offers nothing the server would refuse: past the window, a skipped stop, or nothing missing', () => {
    expect(stopFooter(done('completed', ['seal'], '2026-11-09T09:00:00Z'), [], NOW)).toEqual({ primary: null, quiet: [] });
    expect(stopFooter(done('skipped', ['seal'], '2026-11-24T09:00:00Z'), [], NOW)).toEqual({ primary: null, quiet: [] });
    expect(stopFooter(done('completed', ['seal'], '2026-11-24T09:00:00Z', [photo('seal')]), [], NOW)).toEqual({ primary: null, quiet: [] });
  });
});
