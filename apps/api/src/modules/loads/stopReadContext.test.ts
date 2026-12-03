import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { stopReadContext } from "./stopReadContext.js";

/**
 * W6b: the stop and the McLeod order behind a driver-scan read. What it can get wrong: another carrier's rows (service
 * role), an assembly spanning two stops or two slots treated as one stop's paper, and the tie-out's shipper taken
 * from a delivery stop's name.
 */
const ORG = "org-1";
const photo = (id: string, over: Record<string, unknown> = {}) => ({ id, stop_id: "stop-1", slot: "bol", driver_id: "drv-2", ...over });
function world(photos: Record<string, unknown>[], kind = "pickup") {
  return createSupabaseRecorder({
    tables: {
      load_stop_photos: photos,
      load_stops: [{ id: "stop-1", load_id: "load-1", kind, name: "Acme Coatings", appointment_start: "2026-12-04T14:00:00Z" }],
      loads: [{ id: "load-1", vehicle_id: "veh-1", trailer_id: "tr-1", driver_id: "drv-1", bol_number: "0135071", pieces: 12, weight_lbs: "22046.00" }],
    },
  });
}

describe("stopReadContext", () => {
  it("names the stop, its load's equipment, the scanning driver and McLeod's order", async () => {
    const rec = world([photo("p1"), photo("p2")]);
    expect(await stopReadContext(rec.client, ORG, ["p1", "p2"])).toEqual({
      stopId: "stop-1", slot: "bol", stopKind: "pickup", loadId: "load-1", vehicleId: "veh-1", trailerId: "tr-1",
      driverId: "drv-2", appointmentAt: "2026-12-04T14:00:00Z", declaredPages: null,
      order: { bolNumber: "0135071", pieces: 12, weightLb: 22046, shipperName: "Acme Coatings" },
    });
    expectOrgScoped(rec, ORG);
  });

  it("is null when the photos span two stops or two slots, or one is missing", async () => {
    expect(await stopReadContext(world([photo("p1"), photo("p2", { stop_id: "stop-2" })]).client, ORG, ["p1", "p2"])).toBeNull();
    expect(await stopReadContext(world([photo("p1"), photo("p2", { slot: "pod" })]).client, ORG, ["p1", "p2"])).toBeNull();
    expect(await stopReadContext(world([photo("p1")]).client, ORG, ["p1", "p2"])).toBeNull();
  });

  it("takes no shipper from a delivery stop's name", async () => {
    const ctx = await stopReadContext(world([photo("p1")], "dropoff").client, ORG, ["p1"]);
    expect(ctx?.order.shipperName).toBeNull();
  });

  it("takes the largest page count any page of the document carries (W7a)", async () => {
    const ctx = await stopReadContext(world([photo("p1", { declared_pages: 2 }), photo("p2", { declared_pages: 3 }), photo("p3")]).client, ORG, ["p1", "p2", "p3"]);
    expect(ctx?.declaredPages).toBe(3);
  });
});
