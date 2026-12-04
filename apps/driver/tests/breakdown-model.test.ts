import { describe, expect, it } from 'vitest';
import { canMoveValue, unitChoices } from '../src/features/breakdown/breakdownModel';

describe('Report a breakdown — the units offered (S8a)', () => {
  it('names the truck and trailer, and says when the office already has a case', () => {
    expect(
      unitChoices({
        truck: { id: 't', unitNumber: '1204', openStatus: 'shop_chosen' },
        trailer: { id: 'r', unitNumber: '5309', openStatus: null },
      }),
    ).toEqual([
      { kind: 'truck', label: 'Truck 1204', caseLine: 'Reported — a shop has been chosen' },
      { kind: 'trailer', label: 'Trailer 5309', caseLine: null },
    ]);
  });
  it('offers nothing it cannot name, and keeps "not sure" apart from "no"', () => {
    expect(unitChoices({ truck: null, trailer: null })).toEqual([]);
    expect([canMoveValue('yes'), canMoveValue('no'), canMoveValue('unsure')]).toEqual([true, false, null]);
  });
});
