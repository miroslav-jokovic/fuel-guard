import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { scanDocument } from './engine';
import { decideCapture } from './captureDecision';
import { discardScannerTempFiles } from '@/data/fileStaging';

/**
 * A document's pages, scanned in the app's one scanner and made ready to upload (D-DA14, S2.5): the stop's BOL and
 * POD (`stopCapture.ts`) and a driver's own med card or CDL (DF-14, `features/documents`) all come through here, so
 * every document a driver sends is found, straightened and checked readable the same way before it leaves.
 *
 * Every page is re-encoded (expo-image-manipulator): that strips the original's EXIF — GPS, the driver's home
 * location, device serials (D12/§21) — and sizes a 12 MP frame for a truck-stop connection. JPEG, because every
 * iOS/Android encoder writes it (WEBP is unreliable on iOS). Nothing here touches the network.
 *
 * Moved out of `stopCapture.ts` for DF-14 (2026-12-04) — a second caller, so one copy.
 */

/** Longest edge of a sent page — a legible BOL, seal or med card, ~150 KB after JPEG q0.6. */
const MAX_WIDTH = 1600;
const JPEG_QUALITY = 0.6;

export type ScannedPages =
  | { ok: true; uris: string[] }
  | { ok: false; reason: 'cancelled' | 'error'; message?: string };

/** Re-encode one image for upload; returns the new file's uri. Throws on an encoder failure. */
export async function encodeForUpload(uri: string): Promise<string> {
  const context = ImageManipulator.manipulate(uri);
  context.resize({ width: MAX_WIDTH });
  const rendered = await context.renderAsync();
  const out = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: JPEG_QUALITY });
  return out.uri;
}

/**
 * Scan up to `pages` pages in ONE scanner session (LOAD-WIZARD-PLAN D-LW3). Fewer pages than asked is kept — the
 * caller decides what a short scan means — never thrown away; more than asked is refused by `decideCapture`'s limit.
 * A close is a close, not an error with a sentence.
 */
export async function scanPagesForUpload(pages: number): Promise<ScannedPages> {
  let scan: Awaited<ReturnType<typeof scanDocument>>;
  try {
    scan = await scanDocument(pages);
  } catch (e) {
    return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) };
  }
  if (!scan.ok && scan.reason === 'CAPTURE_CANCELLED') return { ok: false, reason: 'cancelled' };
  const decision = decideCapture(scan, pages);
  if (!decision.accepted) {
    discardScannerTempFiles(decision.discardUris);
    return { ok: false, reason: 'error', message: decision.reasons.join(' ') };
  }
  // In page order, one at a time: the scanner's pipeline is bounded to two pages in flight (Step 1.4).
  const uris: string[] = [];
  for (const page of decision.pages) {
    try {
      uris.push(await encodeForUpload(page.originalOfRecord.uri));
    } catch (e) {
      return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) };
    } finally {
      discardScannerTempFiles([...new Set([page.originalOfRecord.uri, page.enhancedColor.uri])]);
    }
  }
  return { ok: true, uris };
}
