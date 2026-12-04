import { describe, expect, it } from 'vitest';
import { DRIVER_DOCUMENT_KINDS } from '@silvicom/shared';
import { myPaperRows, sentMessage } from '@/features/myPapers/myPapersModel';

describe('My papers (DF-14, DOC3)', () => {
  it('offers exactly the kinds the server takes, in its order', () => {
    expect(myPaperRows().map((r) => r.kind)).toEqual([...DRIVER_DOCUMENT_KINDS]);
  });

  it('says the photo goes to Safety to check, never that it is filed', () => {
    for (const k of DRIVER_DOCUMENT_KINDS) {
      expect(sentMessage(k)).toMatch(/Safety to check/);
      expect(sentMessage(k)).not.toMatch(/filed|on file|updated/i);
    }
  });
});
