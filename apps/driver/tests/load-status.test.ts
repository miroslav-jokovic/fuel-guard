import { describe, expect, it } from 'vitest';
import type { Load } from '@silvicom/shared';
import { LOAD_STATUS, driverLoadStatus as statusOf } from '../src/features/loads/loadStatus';

type L = Pick<Load, 'source' | 'status' | 'stops' | 'acknowledged_at'>;
const manual = (status: Load['status']): L => ({ source: 'manual', status, stops: [], acknowledged_at: null });
const driverLoadStatus = (status: Load['status']) => statusOf(manual(status));
const stop = (status: Load['stops'][number]['status']) => ({ status, actual_departure_at: null, mcleod_removed_at: null }) as Load['stops'][number];

// 0655 (DF-1): a McLeod load the office sent reaches the driver while McLeod still says
// pending_approval / approved. The driver never accepted it, so the app must not say "Accepted".
describe('driverLoadStatus', () => {
  it('reads a sent McLeod load before its first stop departs as Dispatched, not Accepted', () => {
    expect(LOAD_STATUS[driverLoadStatus('pending_approval')].label).toBe('Dispatched');
    expect(LOAD_STATUS[driverLoadStatus('approved')].label).toBe('Dispatched');
  });

  it('keeps Accepted for a load the driver accepted, and the rest unchanged', () => {
    expect(LOAD_STATUS[driverLoadStatus('accepted')].label).toBe('Accepted');
    expect(LOAD_STATUS[driverLoadStatus('offered')].label).toBe('Offered');
    expect(LOAD_STATUS[driverLoadStatus('in_transit')].label).toBe('In transit');
    expect(LOAD_STATUS[driverLoadStatus('delivered')].label).toBe('Delivered');
  });
});

describe('a McLeod load reads its driver phase (T1 N-17)', () => {
  const tms = (status: Load['status'], stops: Load['stops'], acknowledged_at: string | null = null): L =>
    ({ source: 'tms', status, stops, acknowledged_at });

  it('a McLeod load is Dispatched, never Accepted', () => {
    expect(LOAD_STATUS[statusOf(tms('approved', [stop('pending')]))].label).toBe('Dispatched');
    expect(LOAD_STATUS[statusOf(tms('approved', [stop('pending')], '2026-12-02T10:00:00Z'))].label).toBe('Dispatched');
    expect(LOAD_STATUS[statusOf(tms('accepted', [stop('pending')]))].label).toBe('Dispatched');
  });

  it('a McLeod load the driver arrived at is In transit while McLeod still says approved', () => {
    expect(LOAD_STATUS[statusOf(tms('approved', [stop('arrived'), stop('pending')]))].label).toBe('In transit');
  });

  it('a McLeod load is Delivered when every stop is behind the truck, Canceled when McLeod canceled it', () => {
    expect(LOAD_STATUS[statusOf(tms('in_transit', [stop('completed')]))].label).toBe('Delivered');
    expect(LOAD_STATUS[statusOf(tms('canceled', [stop('pending')]))].label).toBe('Canceled');
  });
});
