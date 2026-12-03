import type { SupabaseClient } from "@supabase/supabase-js";
import { PLACARD_PHOTO_SLOTS, type PlacardPhotoSlot } from "@silvicom/shared";

/**
 * The driver's four-side placard photos for a dispatch load (LOAD-WIZARD-PLAN D-LW7, D-LW16), signed for five
 * minutes, so the hazmat record the office approved shows the truck as it left — the closed loop's last step. Newest
 * photo per side: a retake replaces what the office looks at, and every photo stays in `load_stop_photos`.
 *
 * Read by the hazmat detail (behind hazmat view), which is why it lives here and not in dispatch's load detail: a
 * safety manager approving placards need not hold the dispatch section.
 */
export interface PlacardPhoto {
  slot: PlacardPhotoSlot;
  captured_at: string | null;
  uploaded_at: string;
  /** Null when signing failed — the page says "couldn't load", never shows a broken image. */
  url: string | null;
}

const URL_TTL_SECONDS = 300;

export async function placardPhotosOf(admin: SupabaseClient, orgId: string, loadId: string): Promise<PlacardPhoto[]> {
  const { data, error } = await admin
    .from("load_stop_photos")
    .select("slot, storage_path, captured_at, uploaded_at")
    .eq("org_id", orgId)
    .eq("load_id", loadId)
    .in("slot", [...PLACARD_PHOTO_SLOTS])
    .order("uploaded_at", { ascending: false });
  if (error) throw new Error(`load_stop_photos: ${error.message}`);
  const newest = new Map<string, { slot: PlacardPhotoSlot; storage_path: string; captured_at: string | null; uploaded_at: string }>();
  for (const r of (data ?? []) as { slot: PlacardPhotoSlot; storage_path: string; captured_at: string | null; uploaded_at: string }[]) {
    if (!newest.has(r.slot)) newest.set(r.slot, r);
  }
  const rows = PLACARD_PHOTO_SLOTS.map((s) => newest.get(s)).filter((r) => r !== undefined);
  if (rows.length === 0) return [];
  const signed = new Map<string, string>();
  try {
    const { data: urls } = await admin.storage.from("load-photos").createSignedUrls(rows.map((r) => r.storage_path), URL_TTL_SECONDS);
    for (const u of urls ?? []) if (u.path && u.signedUrl) signed.set(u.path, u.signedUrl);
  } catch {
    /* every url stays null — see PlacardPhoto.url */
  }
  return rows.map((r) => ({ slot: r.slot, captured_at: r.captured_at, uploaded_at: r.uploaded_at, url: signed.get(r.storage_path) ?? null }));
}
