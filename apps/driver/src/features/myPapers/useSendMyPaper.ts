import { useMutation } from '@tanstack/react-query';
import type { DriverDocumentKind } from '@silvicom/shared';
import { enqueue, newClientId } from '@/data/outbox';
import { DRIVER_DOCUMENT_KIND } from '@/data/handlers';
import { stageFile } from '@/data/fileStaging';
import { scanPagesForUpload } from '@/capture/scanPages';

export type SendMyPaperResult = { sent: true } | { sent: false; reason: 'cancelled' | 'error'; message?: string };

/**
 * Scan one page in the app's one scanner (S2.5) and queue it for Safety (DF-14). The page is staged under the record
 * id before the record exists, so the outbox owns a file that survives the app closing; the handler uploads it when
 * there is signal and the engine deletes it only after a confirmed delivery.
 */
export function useSendMyPaper() {
  return useMutation({
    mutationFn: async (kind: DriverDocumentKind): Promise<SendMyPaperResult> => {
      const scanned = await scanPagesForUpload(1);
      if (!scanned.ok) return { sent: false, reason: scanned.reason, message: scanned.message };
      const id = newClientId();
      const staged = await stageFile(scanned.uris[0]!, id, 0);
      await enqueue({ id, kind: DRIVER_DOCUMENT_KIND, payload: { kind }, fileUris: [staged] });
      return { sent: true };
    },
  });
}
