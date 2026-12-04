import { describe, expect, it } from 'vitest';
import { callRows, phoneWords } from '../src/features/calls/callLinesModel';

describe('callRows — one tap to the lines the office set (DF-8)', () => {
  it('one row per set line, in the order sent, dialling the stored number', () => {
    expect(callRows([
      { key: 'dispatch', label: 'Dispatch', phone: '+13125550100' },
      { key: 'payroll', label: 'Payroll', phone: '+442071838750' },
    ])).toEqual([
      { key: 'dispatch', title: 'Call dispatch', subtitle: '(312) 555-0100', url: 'tel:+13125550100' },
      { key: 'payroll', title: 'Call payroll', subtitle: '+442071838750', url: 'tel:+442071838750' },
    ]);
    expect(callRows([])).toEqual([]);
  });
  it('words a US number the way it is read aloud', () => {
    expect(phoneWords('+13125550142')).toBe('(312) 555-0142');
  });
});
