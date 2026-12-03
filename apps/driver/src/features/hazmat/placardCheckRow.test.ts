import { describe, expect, it } from 'vitest';
import { placardCheckRow } from './placardCheckRow';

const row = (id: string, status: string, load_id: string | null) => ({ id, status, load_id, created_at: '2026-12-03T10:00:00Z', latest_outcome: null });

describe('placardCheckRow — the stop screen line for the placard check (W7b)', () => {
  it("is the newest record linked to this load, in the driver's words", () => {
    const rows = [row('hz-new', 'needs_review', 'load-1'), row('hz-old', 'cleared', 'load-1')];
    expect(placardCheckRow(rows, 'load-1')).toEqual({
      hazmatLoadId: 'hz-new', title: 'Placards', subtitle: "Waiting for your dispatcher to approve. Don't placard yet.", disc: 'caution',
    });
    expect(placardCheckRow([row('hz', 'cleared', 'load-1')], 'load-1')?.disc).toBe('success');
    expect(placardCheckRow([row('hz', 'rejected', 'load-1')], 'load-1')?.disc).toBe('danger');
    expect(placardCheckRow([row('hz', 'submitted', 'load-1')], 'load-1')?.subtitle).toBe('Checking your BOL…');
  });

  it('sends the driver to dispatch for a record the office replaced', () => {
    expect(placardCheckRow([row('hz', 'superseded', 'load-1')], 'load-1')?.subtitle).toMatch(/Changed by the office/);
  });

  it('shows nothing for another load, a cancelled check or no history', () => {
    expect(placardCheckRow([row('hz', 'cleared', 'load-2')], 'load-1')).toBeNull();
    expect(placardCheckRow([row('hz', 'cancelled', 'load-1')], 'load-1')).toBeNull();
    expect(placardCheckRow(undefined, 'load-1')).toBeNull();
  });
});
