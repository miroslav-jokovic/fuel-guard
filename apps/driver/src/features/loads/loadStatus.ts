import type { Tone } from '@/components';
import type { Load } from '@silvicom/shared';
import { driverLoadPhase, loadBucket } from '@silvicom/shared';
import type { MaterialSymbolName } from '@/theme/materialSymbols.generated';

/** The five states a driver ever sees, out of the eight the lifecycle holds (D45). */
export type DriverLoadStatus = 'offered' | 'dispatched' | 'upcoming' | 'in_transit' | 'delivered' | 'canceled';

/**
 * The word for a load. A McLeod load reads its driver phase (T1 N-17): sent and not yet worked is
 * "Dispatched" — never "Accepted", the driver accepted nothing, McLeod dispatched it (0655, DF-1) —
 * worked is "In transit" whatever McLeod's own status still says, and done is "Delivered" unless McLeod
 * canceled it. A manual load reads its status as before.
 */
export function driverLoadStatus(load: Pick<Load, 'source' | 'status' | 'stops' | 'acknowledged_at'>): DriverLoadStatus {
  const { status } = load;
  if (load.source === 'tms') {
    const phase = driverLoadPhase(load);
    if (phase === 'current') return 'in_transit';
    if (phase === 'previous') return status === 'canceled' ? 'canceled' : 'delivered';
    return 'dispatched';
  }
  if (status === 'offered') return 'offered';
  if (status === 'pending_approval' || status === 'approved') return 'dispatched';
  if (status === 'canceled') return 'canceled';
  if (status === 'delivered') return 'delivered';
  return loadBucket(status) === 'current' ? 'in_transit' : 'upcoming';
}

export const LOAD_STATUS: Record<DriverLoadStatus, { label: string; tone: Tone; icon: MaterialSymbolName }> = {
  offered: { label: 'Offered', tone: 'info', icon: 'schedule' },
  dispatched: { label: 'Dispatched', tone: 'neutral', icon: 'schedule' },
  upcoming: { label: 'Accepted', tone: 'neutral', icon: 'schedule' },
  in_transit: { label: 'In transit', tone: 'action', icon: 'route' },
  delivered: { label: 'Delivered', tone: 'success', icon: 'check_circle' },
  canceled: { label: 'Canceled', tone: 'neutral', icon: 'cancel' },
};
