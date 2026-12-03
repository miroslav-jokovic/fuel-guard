import { driverPlacardView, type MeHazmatLoadRow } from '@silvicom/shared';

/**
 * The stop screen's line for this load's placard check (LOAD-WIZARD-PLAN W7b, D-LW7): after a driver scans a hazmat
 * pickup BOL, the stop itself says whether the placards wait for the dispatcher, are approved, or were sent back, and
 * opens the check. Without it the answer lived only in the hazmat hub, which a driver at the dock does not visit.
 *
 * The driver's history is newest first, so the first record linked to this load is the current one. A record the
 * office replaced (`superseded`) points the driver at dispatch: the correction is the office's record, not in the
 * driver's own history.
 */
export interface PlacardCheckRow {
  hazmatLoadId: string;
  title: string;
  subtitle: string;
  disc: 'info' | 'success' | 'caution' | 'danger';
}

export function placardCheckRow(rows: readonly MeHazmatLoadRow[] | undefined, loadId: string): PlacardCheckRow | null {
  const row = rows?.find((r) => r.load_id === loadId);
  if (!row) return null;
  const base = { hazmatLoadId: row.id, title: 'Placards' };
  switch (driverPlacardView(row.status, null).kind) {
    case 'analyzing':
      return { ...base, subtitle: 'Checking your BOL…', disc: 'info' };
    case 'waiting_approval':
      return { ...base, subtitle: "Waiting for your dispatcher to approve. Don't placard yet.", disc: 'caution' };
    case 'approved':
      return { ...base, subtitle: 'Approved. Tap to see what goes on the truck.', disc: 'success' };
    case 'sent_back':
      return { ...base, subtitle: 'Sent back. Call dispatch before you leave.', disc: 'danger' };
    case 'closed':
      return row.status === 'superseded'
        ? { ...base, subtitle: 'Changed by the office. Ask dispatch for the placards.', disc: 'caution' }
        : null;
  }
}
