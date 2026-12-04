import { photoSlotLabel, type StopReadCheck } from '@silvicom/shared';

/**
 * The stop screen's line for each paper the driver sent (LOAD-WIZARD-PLAN W7c, D-LW3): the server's verdict on the
 * read, in words a driver acts on. "Add page 3" opens the camera for exactly the pages named, through the late-photo
 * path (0645) — the paper reaches the reader only once the stop is posted, so the ask comes after Complete, not at the
 * dock (Q-LW8 records the dock-side lock as open). An office question is never explained to the driver: they cannot
 * fix a reader disagreement from the cab, so "the office is checking it" and nothing to do.
 */
export interface StopReadRow {
  slot: string;
  title: string;
  subtitle: string;
  disc: 'info' | 'success' | 'caution' | 'danger';
  /** Present when the driver can fix it: how many pages to photograph. */
  retakePages?: number;
}

const pageList = (pages: readonly number[]): string =>
  pages.length === 1 ? `Page ${pages[0]} is` : `Pages ${pages.slice(0, -1).join(', ')} and ${pages[pages.length - 1]} are`;

export function stopReadRows(checks: readonly StopReadCheck[] | undefined): StopReadRow[] {
  return (checks ?? []).map((c) => {
    const title = photoSlotLabel(c.slot);
    switch (c.state) {
      case 'reading':
        return { slot: c.slot, title, subtitle: 'Reading the paper you sent…', disc: 'info' };
      case 'accepted':
        return { slot: c.slot, title, subtitle: 'Read. Every page is there.', disc: 'success' };
      case 'office_checking':
        return { slot: c.slot, title, subtitle: 'The office is checking this paper. Nothing to do.', disc: 'info' };
      case 'retake':
        return c.reason === 'no_receiver_signature'
          ? { slot: c.slot, title, subtitle: "No receiver's signature found. Tap to add a signed copy.", disc: 'danger', retakePages: 1 }
          : { slot: c.slot, title, subtitle: `${pageList(c.pages ?? [])} missing. Tap to add ${c.pages && c.pages.length > 1 ? 'them' : 'it'}.`, disc: 'danger', retakePages: Math.max(1, c.pages?.length ?? 1) };
    }
  });
}
