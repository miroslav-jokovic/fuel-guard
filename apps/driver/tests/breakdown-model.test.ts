import { describe, expect, it } from 'vitest';
import { breakdownTextLine, breakdownTextUrl, canMoveValue, unitChoices } from '../src/features/breakdown/breakdownModel';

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

describe('Texting BREAKDOWN (D-RW83)', () => {
  it('teaches the one word the server reads, to the number shown, and opens messages with it typed', () => {
    expect(breakdownTextLine('(555) 000-4444')).toBe(
      'No signal for the app? Text BREAKDOWN to (555) 000-4444 from your phone. The office gets it on your truck.',
    );
    expect(breakdownTextUrl('+15550004444', 'ios')).toBe('sms:+15550004444&body=BREAKDOWN');
    expect(breakdownTextUrl('+15550004444', 'android')).toBe('sms:+15550004444?body=BREAKDOWN');
  });
});
