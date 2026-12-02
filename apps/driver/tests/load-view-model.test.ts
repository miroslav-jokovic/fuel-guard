import { describe, expect, it } from 'vitest';
import type { Load, LoadStop } from '@silvicom/shared';
import { bucketLoads } from '@/features/loads/loadViewModel';
import { loadsListView } from '@/features/loads/loadsListModel';

// T1 N-17: the app buckets a McLeod load by the driver's phase (driverLoadPhase), not McLeod's status.
let n = 0;
function stop(seq: number, over: Partial<LoadStop> = {}): LoadStop {
  return {
    id: `s-${seq}-${(n += 1)}`, seq, kind: seq === 1 ? 'pickup' : 'dropoff', name: `Stop ${seq}`, address_line: null, city: 'Chicago', state: 'IL',
    lat: null, lng: null, appointment_start: `2026-12-0${seq + 1}T10:00:00Z`, appointment_end: null, status: 'pending', arrived_at: null,
    completed_at: null, skip_reason: null, notes: null, required_photos: [], photos: [], external_status: null, actual_arrival_at: null,
    actual_departure_at: null, mcleod_removed_at: null, ...over,
  } as LoadStop;
}
function load(over: Partial<Load> = {}): Load {
  n += 1;
  return {
    id: `l-${n}`, ref: String(1000 + n), status: 'approved', equipment: 'Dry van', commodity: null, hazmat: false, total_miles: 100,
    accepted_at: null, completed_at: null, notes: null, created_at: '2026-12-01T00:00:00Z', vehicle_unit: null, trailer_unit: null,
    source: 'tms', acknowledged_at: '2026-12-01T12:00:00Z', customer_name: null, stops: [stop(1), stop(2)], ...over,
  };
}

describe('bucketLoads by driver phase (T1 N-17)', () => {
  it('an approved McLeod load the driver arrived at is in current', () => {
    const arrived = load({ stops: [stop(1, { status: 'arrived' }), stop(2)] });
    const b = bucketLoads([arrived]);
    expect(b.current.map((l) => l.id)).toEqual([arrived.id]);
    expect(b.upcoming).toEqual([]);
  });

  it('an unacknowledged McLeod load leads the Upcoming list', () => {
    const sooner = load({ stops: [stop(1, { appointment_start: '2026-12-02T06:00:00Z' })] });
    const fresh = load({ acknowledged_at: null, stops: [stop(1, { appointment_start: '2026-12-09T06:00:00Z' })] });
    expect(bucketLoads([sooner, fresh]).upcoming.map((l) => l.id)).toEqual([fresh.id, sooner.id]);
  });

  it('a McLeod load whose every stop McLeod departed is in previous', () => {
    const done = load({ status: 'in_transit', stops: [stop(1, { status: 'completed' })] });
    expect(bucketLoads([done]).previous.map((l) => l.id)).toEqual([done.id]);
  });

  it('the Loads tab puts an arrived McLeod load under Now and names a fresh one New from dispatch', () => {
    const arrived = load({ stops: [stop(1, { status: 'arrived' }), stop(2)] });
    const fresh = load({ acknowledged_at: null });
    const view = loadsListView([arrived, fresh], Date.parse('2026-12-02T08:00:00Z'));
    expect(view.groups.map((g) => [g.key, g.rows.map((r) => r.loadId)])).toEqual([['now', [arrived.id]], ['next', [fresh.id]]]);
    expect(view.groups[1]?.rows[0]?.subtitle.startsWith('New from dispatch')).toBe(true);
    expect(view.offers).toEqual([]);
  });
});
