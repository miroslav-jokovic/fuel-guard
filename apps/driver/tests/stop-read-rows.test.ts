import { describe, expect, it } from 'vitest';
import { stopReadRows } from '../src/features/loads/stopReadRows';

describe('stopReadRows — the stop says what happened to the paper the driver sent (W7c)', () => {
  it('names the missing pages by number and offers exactly that many photos', () => {
    expect(stopReadRows([{ slot: 'bol', state: 'retake', pages: [3], reason: 'pages_missing' }])[0]).toMatchObject({
      subtitle: 'Page 3 is missing. Tap to add it.', disc: 'danger', retakePages: 1,
    });
    expect(stopReadRows([{ slot: 'bol', state: 'retake', pages: [2, 3], reason: 'pages_missing' }])[0]).toMatchObject({
      subtitle: 'Pages 2 and 3 are missing. Tap to add them.', retakePages: 2,
    });
  });

  it('asks for a signed POD, and says read when every page is there', () => {
    expect(stopReadRows([{ slot: 'pod', state: 'retake', pages: [], reason: 'no_receiver_signature' }])[0]!.subtitle).toMatch(/signature/);
    expect(stopReadRows([{ slot: 'bol', state: 'accepted' }])[0]).toMatchObject({ disc: 'success' });
  });

  it("gives the driver nothing to do for the office's questions, and no row before anything was sent", () => {
    expect(stopReadRows([{ slot: 'bol', state: 'office_checking' }])[0]).toMatchObject({ subtitle: 'The office is checking this paper. Nothing to do.' });
    expect(stopReadRows([{ slot: 'bol', state: 'office_checking' }])[0]!.retakePages).toBeUndefined();
    expect(stopReadRows(undefined)).toEqual([]);
  });
});
