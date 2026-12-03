import { describe, expect, it } from 'vitest';
import { hexOf, latePhotosBody, loadActionBody, pendingArrival, stopActionBody } from '@/data/loadActionBodies';

// T1 N-17 (D-MK23, D-MK21): what the phone posts for each load action. The record's own id is the
// action id, so 0661 can tell a replay from a new action.
const RECORD_ID = '11111111-1111-4111-8111-000000000001';
const ARRIVE_ID = '11111111-1111-4111-8111-000000000002';
const photo = { id: 'p1', slot: 'bol', storage_path: 'org/drv/load/p1.jpg', captured_at: '2026-12-02T10:00:00Z', local_uri: 'file:///staged/p1.jpg' };

describe('load action bodies (T1 N-17)', () => {
  it('a load action posts the outbox record id as action_id', () => {
    const { loadId, body } = loadActionBody({ id: RECORD_ID, payload: { load_id: 'L1', occurred_at: '2026-12-02T10:00:00Z' } });
    expect(loadId).toBe('L1');
    expect(body).toEqual({ occurred_at: '2026-12-02T10:00:00Z', action_id: RECORD_ID });
    expect(stopActionBody({ id: RECORD_ID, payload: { load_id: 'L1', stop_id: 'S1', status: 'arrived' } }).action_id).toBe(RECORD_ID);
    expect(latePhotosBody({ id: RECORD_ID, payload: { photos: [photo] } }).action_id).toBe(RECORD_ID);
  });

  it('a record queued before this build still posts its record id', () => {
    // The payload shape an older build queued: no action id, no arrival — the record id existed all along.
    const old = { id: RECORD_ID, payload: { load_id: 'L1', stop_id: 'S1', status: 'completed', occurred_at: '2026-11-20T08:00:00Z', photos: [photo] } };
    const body = stopActionBody(old);
    expect(body.action_id).toBe(RECORD_ID);
    expect(body).not.toHaveProperty('arrived_at');
    expect(body.photos).toEqual([{ id: 'p1', slot: 'bol', storage_path: 'org/drv/load/p1.jpg', captured_at: '2026-12-02T10:00:00Z' }]);
  });

  it("carries a document page's declared page count to the API (W7a)", () => {
    const body = stopActionBody({ id: RECORD_ID, payload: { status: 'completed', photos: [{ ...photo, declared_pages: 3 }] } });
    expect(body.photos[0]).toMatchObject({ declared_pages: 3 });
    expect(body.photos[0]).not.toHaveProperty('local_uri');
  });

  it('a Complete after an unsent Arrive carries the arrival and its record id', () => {
    const queue = [
      { id: ARRIVE_ID, kind: 'load_stop', status: 'failed', payload: { load_id: 'L1', stop_id: 'S1', status: 'arrived', occurred_at: '2026-12-02T09:00:00Z' } },
      { id: 'other-stop', kind: 'load_stop', status: 'pending', payload: { load_id: 'L1', stop_id: 'S2', status: 'arrived', occurred_at: '2026-12-02T09:30:00Z' } },
      { id: 'sent', kind: 'load_stop', status: 'done', payload: { load_id: 'L1', stop_id: 'S1', status: 'arrived', occurred_at: '2026-12-02T09:45:00Z' } },
    ];
    const arrival = pendingArrival(queue, 'L1', 'S1');
    expect(arrival).toEqual({ arrived_at: '2026-12-02T09:00:00Z', arrive_action_id: ARRIVE_ID });
    const body = stopActionBody({ id: RECORD_ID, payload: { load_id: 'L1', stop_id: 'S1', status: 'completed', ...arrival } });
    expect(body).toMatchObject({ status: 'completed', action_id: RECORD_ID, arrived_at: '2026-12-02T09:00:00Z', arrive_action_id: ARRIVE_ID });
  });

  it('a Complete whose Arrive already landed carries no arrival', () => {
    const queue = [{ id: ARRIVE_ID, kind: 'load_stop', status: 'done', payload: { load_id: 'L1', stop_id: 'S1', status: 'arrived', occurred_at: '2026-12-02T09:00:00Z' } }];
    expect(pendingArrival(queue, 'L1', 'S1')).toBeNull();
  });

  it('each uploaded photo carries the hex SHA-256 of its bytes', () => {
    const sha = 'a'.repeat(64);
    expect(stopActionBody({ id: RECORD_ID, payload: { status: 'completed', photos: [photo] } }, { p1: sha }).photos[0]).toMatchObject({ sha256: sha });
    expect(hexOf(new Uint8Array([0, 15, 255]).buffer)).toBe('000fff');
  });
});
