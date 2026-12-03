import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { vehicleInShop } from "./inShop.js";

/** D-ORC35 / D-ORC10 (ORC-C4): a truck the office set aside `unit_in_shop` is in the shop until the snooze's date. */
const ORG = "00000000-0000-4000-8000-0000000000aa";
const NOW = new Date("2026-12-03T15:00:00Z");
const V765 = "00000000-0000-4000-8000-00000000c765";
const V812 = "00000000-0000-4000-8000-00000000c812";

function fake(lines: { id: string; subject_samsara_id: string; snoozed_until: string }[]) {
  return createSupabaseRecorder({
    tables: {
      follow_ups: () => ({ data: lines }),
      vehicles: () => ({
        data: [
          { id: V765, samsara_vehicle_id: "s-765", unit_number: "765", assigned_driver_id: null },
          { id: V812, samsara_vehicle_id: "s-812", unit_number: "812", assigned_driver_id: null },
        ],
      }),
    },
  });
}

describe("vehicleInShop", () => {
  it("answers each asked truck with the open in-shop line and its date, the later of two; an unasked truck is left out", async () => {
    const rec = fake([
      { id: "f1", subject_samsara_id: "s-765", snoozed_until: "2026-12-05T00:00:00Z" },
      { id: "f2", subject_samsara_id: "s-765", snoozed_until: "2026-12-07T00:00:00Z" },
      { id: "f3", subject_samsara_id: "s-812", snoozed_until: "2026-12-04T00:00:00Z" },
    ]);
    const out = await vehicleInShop(rec.client, ORG, [V765], NOW);
    expect([...out]).toEqual([[V765, { followUpId: "f2", until: "2026-12-07T00:00:00.000Z" }]]);
    expectOrgScoped(rec, ORG);
  });

  it("asks only for open truck lines set aside unit_in_shop whose date is still ahead", async () => {
    const rec = fake([]);
    expect((await vehicleInShop(rec.client, ORG, [V765], NOW)).size).toBe(0);
    const filters = rec.forTable("follow_ups")[0]!.filters();
    expect(filters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ col: "subject_kind", val: "truck" }),
        expect.objectContaining({ col: "snooze_reason", val: "unit_in_shop" }),
        expect.objectContaining({ col: "status", val: "closed" }),
        expect.objectContaining({ col: "snoozed_until", val: NOW.toISOString() }),
      ]),
    );
    expect(rec.forTable("vehicles")).toHaveLength(0);
  });

  it("asks nothing for no trucks", async () => {
    const rec = fake([]);
    expect((await vehicleInShop(rec.client, ORG, [], NOW)).size).toBe(0);
    expect(rec.queries).toHaveLength(0);
  });
});
