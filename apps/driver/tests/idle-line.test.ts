import { describe, expect, it } from 'vitest';
import { idleLine } from '../src/features/score/idleModel';

const res = (idle: { engineOnH: number; idleH: number; avoidableH: number; idlePct: number } | null) => ({ from: '2026-11-23', to: '2026-11-29', idle });

describe('idleLine — the board\'s hours for the score week (DF-13)', () => {
  it('says the idle hours, the share of engine-on, and what could have been engine-off', () => {
    expect(idleLine(res({ engineOnH: 48, idleH: 6.25, avoidableH: 2.5, idlePct: 13.02 }))).toEqual({
      title: '6 hr, 15 min idling',
      subtitle: '13% of 48 hr with the engine on · 2 hr, 30 min could have been engine-off',
    });
  });
  it('does not mention avoidable idle when the board found none, and shows nothing without a row', () => {
    expect(idleLine(res({ engineOnH: 10, idleH: 1, avoidableH: 0, idlePct: 10 }))?.subtitle).toBe('10% of 10 hr with the engine on');
    expect(idleLine(res(null))).toBeNull();
    expect(idleLine(undefined)).toBeNull();
  });
});
