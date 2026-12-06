import { describe, expect, it } from 'vitest';
import { driverDocumentSubmitBody, uploadAlreadyThere } from '@/data/driverDocumentBody';

const ID = '3f2b9c1e-8d4a-4b6f-9e21-5c7a0d1e2f34';
const SRC = '5a5a5a5a-1111-4222-8333-444444444444';
const SHA = 'a'.repeat(64);

describe('the My papers send (DF-14, DOC3)', () => {
  it('submits under the record id, so a replay is the same review row', () => {
    expect(driverDocumentSubmitBody({ id: ID, payload: { kind: 'medical_card' } }, SRC, SHA)).toEqual({
      action_id: ID, kind: 'medical_card', source_id: SRC, sha256: SHA,
    });
  });

  it('calls a record with a kind the server does not take malformed, not retryable', () => {
    expect(driverDocumentSubmitBody({ id: ID, payload: { kind: 'fuel_receipt' } }, SRC, SHA)).toBeNull();
    expect(driverDocumentSubmitBody({ id: ID, payload: null }, SRC, SHA)).toBeNull();
  });

  it("treats a PUT that meets its own earlier upload as done, and any other refusal as a failure", () => {
    expect(uploadAlreadyThere(400, '{"statusCode":"409","error":"Duplicate","message":"The resource already exists"}')).toBe(true);
    expect(uploadAlreadyThere(409, 'already exists')).toBe(true);
    expect(uploadAlreadyThere(400, 'invalid signature')).toBe(false);
    expect(uploadAlreadyThere(500, 'already exists')).toBe(false);
  });
});
