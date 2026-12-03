import { describe, expect, it } from "vitest";
import { PLACARD_PHOTO_SLOTS, photoSlotLabel, placardPhotoSlotsFor } from "./loadsContract.js";

const check = (o: Partial<{ load_id: string; placard_stop_id: string | null; placards_required: boolean | null; status: string }>) =>
  ({ load_id: "load-1", placard_stop_id: "stop-1", placards_required: true, status: "cleared", ...o });

describe("placardPhotoSlotsFor — the four-side placard photo (D-LW16)", () => {
  it("asks for all four sides at the stop whose BOL proposed an approved, placarded record", () => {
    expect(placardPhotoSlotsFor("stop-1", "load-1", [check({})])).toEqual([...PLACARD_PHOTO_SLOTS]);
    expect(PLACARD_PHOTO_SLOTS.map(photoSlotLabel)).toEqual(["Placard — front", "Placard — back", "Placard — driver side", "Placard — passenger side"]);
  });

  it("asks nothing before approval, without placards, at another stop or for another load", () => {
    expect(placardPhotoSlotsFor("stop-1", "load-1", [check({ status: "needs_review", placards_required: null })])).toEqual([]);
    expect(placardPhotoSlotsFor("stop-1", "load-1", [check({ placards_required: false })])).toEqual([]);
    expect(placardPhotoSlotsFor("stop-2", "load-1", [check({})])).toEqual([]);
    expect(placardPhotoSlotsFor("stop-1", "load-2", [check({})])).toEqual([]);
    expect(placardPhotoSlotsFor("stop-1", "load-1", undefined)).toEqual([]);
  });

  it("lets the newest check for the load decide — a newer one sent back stops the ask", () => {
    expect(placardPhotoSlotsFor("stop-1", "load-1", [check({ status: "rejected", placards_required: null }), check({})])).toEqual([]);
  });
});
