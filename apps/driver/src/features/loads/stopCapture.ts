import * as ImagePicker from 'expo-image-picker';
import { isDocumentSlot } from '@silvicom/shared';
import { newClientId } from '@/data/outbox';
import { encodeForUpload, scanPagesForUpload } from '@/capture/scanPages';
import type { SessionCapture } from './stopCaptureModel';

/**
 * The camera → process pipeline for one photo slot (Phase 3C). Isolated from the screen so the native
 * surface lives in one place.
 *
 * A thing (trailer, seal, damage) is photographed with the OS camera (expo-image-picker): the capture
 * UX drivers already know. A document is scanned instead (`capturePhotoForSlot` below).
 *
 * The result is ALWAYS re-encoded, by `encodeForUpload` in `@/capture/scanPages` — the one place that strips EXIF
 * and sizes a frame for upload, shared with a driver's own papers (DF-14). The DB path is just text, so the
 * extension is ours to choose (see buildStopPhotos → '.jpg'). Nothing here touches the network.
 */


export type CaptureResult =
  | { ok: true; captures: SessionCapture[] }
  | { ok: false; reason: 'cancelled' | 'permission' | 'error'; message?: string };

/**
 * One photo for a stop's slot. A DOCUMENT slot (the bill of lading) is SCANNED with the app's one
 * scanner — the same one the hazmat Capture BOL opens (owner, 2026-11-23) — so the page is found,
 * straightened and checked readable before it is kept; a refused page says why, in the scanner's words,
 * and the driver scans again. Every other slot (trailer, seal, damage) is a plain photo of a thing.
 */
export async function capturePhotoForSlot(slot: string, pages = 1): Promise<CaptureResult> {
  return isDocumentSlot(slot) ? scanDocumentForSlot(slot, pages) : photographSlot(slot);
}

/** A document's pages in ONE scanner session (D-LW3), through the one scan-and-encode path (`scanPagesForUpload`). */
async function scanDocumentForSlot(slot: string, pages: number): Promise<CaptureResult> {
  const scanned = await scanPagesForUpload(pages);
  if (!scanned.ok) return scanned;
  const capturedAt = new Date().toISOString();
  return { ok: true, captures: scanned.uris.map((localUri) => ({ photoId: newClientId(), slot, localUri, capturedAt })) };
}

async function photographSlot(slot: string): Promise<CaptureResult> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) return { ok: false, reason: 'permission' };

  let picked: ImagePicker.ImagePickerResult;
  try {
    // exif:false keeps EXIF out of the RESULT object; the re-encode below strips it from the FILE.
    picked = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false });
  } catch (e) {
    return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) };
  }

  const asset = picked.assets?.[0];
  if (picked.canceled || !asset) return { ok: false, reason: 'cancelled' };

  return encodeForSlot(asset.uri, slot);
}

async function encodeForSlot(uri: string, slot: string): Promise<CaptureResult> {
  try {
    return { ok: true, captures: [{ photoId: newClientId(), slot, localUri: await encodeForUpload(uri), capturedAt: new Date().toISOString() }] };
  } catch (e) {
    return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) };
  }
}
