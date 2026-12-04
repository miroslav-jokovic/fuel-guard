import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { idlingEscalationTarget } from "./escalation.js";

// ORC-I1 (Q-ORC32, D-ORC84): an escalated idling problem goes to the truck's own dispatcher when McLeod names one
// with a 360 login, else to the dispatch role — read through `placardApproverFor`, never a list of people.

const ORG = "org-1";
function db(over: { loadDispatcher?: string | null; linkedUser?: string | null; hasLoad?: boolean } = {}) {
  const load = { id: "load-1", vehicle_id: "v1", driver_id: null, ref: "R1", status: "in_transit", source: "mcleod", external_status: null, customer_name: null, dispatcher_external_id: over.loadDispatcher ?? "dispatcher-a", trailer_id: null, drivers: null, trailers: null };
  return createSupabaseRecorder({
    tables: {
      loads: over.hasLoad === false ? [] : [load],
      load_stops: [],
      vehicles: [{ mcleod_fleet_code: null }],
      tms_dispatchers: [{ external_id: "dispatcher-a", display_name: "Dispatcher A", is_system: false, is_active: true, user_id: over.linkedUser === undefined ? "user-a" : over.linkedUser }],
      tms_fleets: [],
    },
  });
}

describe("idling escalation target (Q-ORC32)", () => {
  it("is the truck's own dispatcher when linked to a 360 login", async () => {
    const rec = db();
    expect(await idlingEscalationTarget(rec.client, ORG, "v1")).toEqual({ kind: "user", userId: "user-a", via: "own_dispatcher" });
    expectOrgScoped(rec, ORG);
  });

  it("falls back to the dispatch role when the load's dispatcher has no 360 login", async () => {
    expect(await idlingEscalationTarget(db({ linkedUser: null }).client, ORG, "v1")).toEqual({ kind: "role", via: "no_linked_dispatcher" });
  });

  it("falls back to the dispatch role when the truck has no load", async () => {
    expect(await idlingEscalationTarget(db({ hasLoad: false }).client, ORG, "v1")).toEqual({ kind: "role", via: "no_load" });
  });
});
