import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { placardPhotosOf } from "./placardPhotos.js";

describe("placardPhotosOf (D-LW7, D-LW16)", () => {
  it("returns the newest photo per side in front/back/left/right order, signed, org-scoped", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        load_stop_photos: [
          { slot: "placard_back", storage_path: "b2", captured_at: null, uploaded_at: "2026-12-03T12:05:00Z" },
          { slot: "placard_front", storage_path: "f1", captured_at: null, uploaded_at: "2026-12-03T12:01:00Z" },
          { slot: "placard_back", storage_path: "b1", captured_at: null, uploaded_at: "2026-12-03T12:00:00Z" },
        ],
      },
    });
    const photos = await placardPhotosOf(rec.client, "org-1", "load-1");
    expect(photos.map((p) => [p.slot, p.uploaded_at])).toEqual([
      ["placard_front", "2026-12-03T12:01:00Z"],
      ["placard_back", "2026-12-03T12:05:00Z"],
    ]);
    expectOrgScoped(rec, "org-1");
  });

  it("returns nothing when the driver has not sent any", async () => {
    const rec = createSupabaseRecorder({ tables: { load_stop_photos: [] } });
    expect(await placardPhotosOf(rec.client, "org-1", "load-1")).toEqual([]);
  });
});
