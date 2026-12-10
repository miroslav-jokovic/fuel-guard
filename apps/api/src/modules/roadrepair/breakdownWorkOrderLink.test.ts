import { describe, expect, it } from "vitest";
import { createSupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { linkRepairWorkOrder } from "./breakdownWorkOrderLink.js";

// RW-R4 (D-RW78, BLACK Q8 a): lane W's approve route records the approval on the case through 0772's person door.
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ANA = "11111111-2222-4333-8444-555555555555";
const CASE = "33333333-4444-4555-8666-777777777777";
const ORDER = "44444444-5555-4666-8777-888888888888";

describe("linkRepairWorkOrder (RW-R4)", () => {
  it("calls 0772's door with the org, the person, the case and the 360 order, and answers the case", async () => {
    const rec = createSupabaseRecorder({ rpc: { link_breakdown_repair_work_order: { id: CASE, status: "shop_chosen", version: 4, linked: true } } });
    expect(await linkRepairWorkOrder(rec.client, ORG, ANA, CASE, ORDER)).toEqual({ id: CASE, status: "shop_chosen", version: 4, linked: true });
    expect(rec.rpcs()).toEqual([{ fn: "link_breakdown_repair_work_order", args: { p_org: ORG, p_actor: ANA, p_id: CASE, p_repair_work_order: ORDER } }]);
  });

  it("⚠ a refusal (a closed case: BD003) is an answer; a fault throws", async () => {
    const closed = createSupabaseRecorder({ rpc: { link_breakdown_repair_work_order: { error: { code: "BD003", message: "closed" } } } });
    expect(await linkRepairWorkOrder(closed.client, ORG, ANA, CASE, ORDER)).toMatchObject({ status: 409 });
    const fault = createSupabaseRecorder({ rpc: { link_breakdown_repair_work_order: { error: { code: "57014", message: "statement timeout" } } } });
    await expect(linkRepairWorkOrder(fault.client, ORG, ANA, CASE, ORDER)).rejects.toThrow(/statement timeout/);
  });
});
