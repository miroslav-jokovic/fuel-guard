import { describe, expect, it } from 'vitest';
import { referralRefusal } from '../src/features/referrals/referralModel';

describe('referralRefusal — the API\'s own rules, before the queue (DF-19)', () => {
  it('asks for a name and a number a recruiter can dial', () => {
    expect(referralRefusal(' ', '3125550142')).toEqual({ field: 'name', message: 'Enter their name' });
    expect(referralRefusal('Dana Kelly', '555-01')?.field).toBe('phone');
    expect(referralRefusal('Dana Kelly', '(312) 555-0142')).toBeNull();
  });
});
