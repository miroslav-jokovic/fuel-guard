import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readHosClocksWithCycle } from "./hosClocksReads.js";

const ORG = "11111111-1111-4111-8111-111111111111";

describe("readHosClocksWithCycle", () => {
  it("returns each driver's clocks with 0767's cycle fields, keyed by our driver id, org-scoped", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        driver_hos_clocks: [
          { samsara_driver_id: "s-1", duty_status: "driving", drive_remaining_ms: "18000000", shift_remaining_ms: 25200000,
            cycle_remaining_ms: 108000000, break_remaining_ms: 10800000, fetched_at: "2026-12-11T14:59:00Z",
            cycle_tomorrow_ms: "136800000", cycle_started_at: "2026-12-05T06:00:00Z" },
          // A Samsara driver we cannot name is left out, as the board's reader does.
          { samsara_driver_id: "s-9", duty_status: "off_duty", drive_remaining_ms: 0, shift_remaining_ms: 0,
            cycle_remaining_ms: 0, break_remaining_ms: 0, fetched_at: "2026-12-11T14:59:00Z", cycle_tomorrow_ms: null, cycle_started_at: null },
        ],
        drivers: [{ id: "d-1", samsara_driver_id: "s-1" }],
      },
    });
    const m = await readHosClocksWithCycle(rec.client, ORG);
    expect([...m.keys()]).toEqual(["d-1"]);
    expect(m.get("d-1")).toMatchObject({ status: "driving", driveRemainingMs: 18000000, cycleTomorrowMs: 136800000, cycleStartedAt: "2026-12-05T06:00:00Z" });
    expectOrgScoped(rec, ORG);
  });

  it("reads no drivers when there are no clocks", async () => {
    const rec = createSupabaseRecorder({ tables: { driver_hos_clocks: [] } });
    expect((await readHosClocksWithCycle(rec.client, ORG)).size).toBe(0);
    expect(rec.forTable("drivers")).toHaveLength(0);
  });
});
