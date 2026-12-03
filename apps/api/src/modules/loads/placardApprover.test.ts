import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { placardApproverFor, placardApproverOf } from "./placardApprover.js";

/**
 * Q-LW1 → D-LW15 (owner 2026-12-03): the dispatcher of the load, else of the truck's fleet, approves the placards a
 * driver's BOL proposed. What this can get wrong: naming a dispatcher nobody linked to a login, a retired or system
 * dispatcher, the fleet's dispatcher over the load's own, and another carrier's rows.
 */
const links = {
  dispatchers: [
    { id: "vinniev", name: "Vinnie", isSystem: false, isActive: true, userId: "user-vinnie" },
    { id: "anaj", name: "Ana", isSystem: false, isActive: true, userId: "user-ana" },
    { id: "gone", name: "Gone", isSystem: false, isActive: false, userId: "user-gone" },
    { id: "edi", name: "EDI", isSystem: true, isActive: true, userId: "user-edi" },
    { id: "nolink", name: "No login", isSystem: false, isActive: true, userId: null },
  ],
  fleets: [{ code: "VINNIEV", dispatcherId: "vinniev" }],
};

describe("placardApproverOf", () => {
  it("is the load's own dispatcher first, matched without regard to case", () => {
    expect(placardApproverOf({ dispatcher_external_id: "ANAJ" }, "VINNIEV", links)).toBe("user-ana");
  });
  it("falls back to the truck's fleet dispatcher", () => {
    expect(placardApproverOf({ dispatcher_external_id: null }, "VINNIEV", links)).toBe("user-vinnie");
    expect(placardApproverOf({ dispatcher_external_id: "nolink" }, "VINNIEV", links)).toBe("user-vinnie");
  });
  it("names nobody for a retired, system or unlinked dispatcher with no fleet behind it", () => {
    for (const id of ["gone", "edi", "nolink", "unknown"]) expect(placardApproverOf({ dispatcher_external_id: id }, null, links)).toBeNull();
  });
});

describe("placardApproverFor", () => {
  it("reads the load, the truck's fleet and the dispatcher links, org-scoped", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        loads: [{ id: "load-1", dispatcher_external_id: null, vehicle_id: "veh-1" }],
        vehicles: [{ id: "veh-1", mcleod_fleet_code: "VINNIEV" }],
        tms_dispatchers: [{ external_id: "vinniev", display_name: "Vinnie", is_system: false, is_active: true, user_id: "user-vinnie" }],
        tms_fleets: [{ code: "VINNIEV", dispatcher_external_id: "vinniev" }],
      },
    });
    expect(await placardApproverFor(rec.client, "org-1", "load-1")).toBe("user-vinnie");
    expectOrgScoped(rec, "org-1");
  });
});
