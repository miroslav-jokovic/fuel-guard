import type { LoadStop } from '@silvicom/shared';
import { listUnfinished } from '@/data/outbox';
import { pendingArrival } from '@/data/loadActionBodies';
import { postsPagesNow, type DeclaredPages, type SessionCapture } from './stopCaptureModel';
import { useAddStopPhotos } from './useLoads';

/**
 * Post a document's pages the moment they are scanned, on a stop the server has as arrived (LOAD-WIZARD-PLAN Q-LW8,
 * owner ruling 2026-12-04; migration 0716), so the reader answers while the driver is still at the dock. The pages
 * become the stop's photos — queued exactly as a late photo is (`useAddStopPhotos`) — not session captures, so
 * Complete neither counts nor sends them twice.
 *
 * Resolves true when the pages were queued; false when they must stay in the session for Complete: the rule says wait
 * (`postsPagesNow`), or queuing failed (profile still loading) — a page is never dropped on the way.
 */
export function usePostPagesNow() {
  const addPhotos = useAddStopPhotos();
  return async (input: { loadId: string; stop: Pick<LoadStop, 'id' | 'status'>; slot: string; captures: readonly SessionCapture[]; declared: DeclaredPages }): Promise<boolean> => {
    const arrivalUnsent = pendingArrival(await listUnfinished(), input.loadId, input.stop.id) !== null;
    if (!postsPagesNow(input.stop.status, input.slot, arrivalUnsent)) return false;
    try {
      await addPhotos.mutateAsync({ loadId: input.loadId, stopId: input.stop.id, captures: input.captures, declared: input.declared });
      return true;
    } catch {
      return false;
    }
  };
}
