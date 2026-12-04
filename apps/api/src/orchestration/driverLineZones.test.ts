import { describe, expect, it } from "vitest";
import { canSendSmsInZones } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../testing/supabaseRecorder.js";
import { driverLineZones } from "./driverLineZones.js";

/**
 * D-ORC74 (ORC-CN0): the one quiet-hours rule is 9:00–20:00 where the driver's truck is. Unknown is the all-US
 * strict window, never a guess.
 */
const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const CO = "33333333-3333-4333-8333-333333333333";
const T1 = "44444444-4444-4444-8444-444444444444";
const T2 = "55555555-5555-4555-8555-555555555555";
const NOW = new Date("2026-12-04T15:00:00Z");
const RECENT = "2026-12-04T14:50:00Z";

const vehicle = (id: string, driverId: string | null, coDriverId: string | null = null) =>
  ({ id, unit_number: id.slice(0, 3), status: "active", assigned_driver_id: driverId, co_driver_id: coDriverId });
const people = [DRIVER, CO].map((id) => ({ id, first_name: "A", last_name: "B" }));
const position = (vehicleId: string, place: string | null, at = RECENT) =>
  ({ vehicle_id: vehicleId, lat: 0, lng: 0, formatted_location: place, sampled_at: at, engine_state: null, engine_state_at: null });
const world = (vehicles: unknown[], positions: unknown[]) => createSupabaseRecorder({ tables: { vehicles, drivers: people, vehicle_positions: positions } });

describe("where a driver is, for quiet hours", () => {
  it("is the zones of the state their truck last reported, both zones for a state that spans two", async () => {
    const rec = world([vehicle(T1, DRIVER)], [position(T1, "I-40, Amarillo, TX, 79101")]);
    expect((await driverLineZones(rec.client, ORG, DRIVER, NOW)).sort()).toEqual(["America/Chicago", "America/Denver"]);
    expectOrgScoped(rec, ORG);
  });

  it("covers a team's second seat", async () => {
    const rec = world([vehicle(T1, DRIVER, CO)], [position(T1, "Elgin, IL, 60123")]);
    expect(await driverLineZones(rec.client, ORG, CO, NOW)).toEqual(["America/Chicago"]);
  });

  it("is unknown — the strict window — with no driver, no truck, a day-old position, or a place it cannot read", async () => {
    expect(await driverLineZones(world([], []).client, ORG, null, NOW)).toEqual([]);
    expect(await driverLineZones(world([vehicle(T1, CO)], [position(T1, "Elgin, IL, 60123")]).client, ORG, DRIVER, NOW)).toEqual([]);
    expect(await driverLineZones(world([vehicle(T1, DRIVER)], [position(T1, "Elgin, IL, 60123", "2026-12-03T14:00:00Z")]).client, ORG, DRIVER, NOW)).toEqual([]);
    expect(await driverLineZones(world([vehicle(T1, DRIVER), vehicle(T2, DRIVER)], [position(T1, "Elgin, IL, 60123"), position(T2, null)]).client, ORG, DRIVER, NOW)).toEqual([]);
    // 9 am Central, inside the carrier's 9-to-8 but outside the all-US window (1–6 pm Central): an unknown is held.
    expect(canSendSmsInZones(NOW, [])).toBe(false);
  });

  it("is unknown when a read fails, never a send", async () => {
    const rec = createSupabaseRecorder({ tables: { vehicles: () => { throw new Error("down"); } } });
    expect(await driverLineZones(rec.client, ORG, DRIVER, NOW)).toEqual([]);
  });
});
