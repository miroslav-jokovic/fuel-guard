import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { billMatchSources, readBillMatchBase } from "./matchSources.js";

const ORG = "org-1";

// Invented rows; FleetPal ids are short opaque strings in the same shape as the vendor's.
function recorder() {
  return createSupabaseRecorder({
    tables: {
      fleetpal_units: [
        { fleetpal_id: "u-1", number: "694", vin: null, archived_at: null },
        { fleetpal_id: "u-old", number: "569", vin: null, archived_at: "2026-10-01T00:00:00Z" },
      ],
      fleetpal_vendor_locations: [{ fleetpal_id: "s-1", vendor_fleetpal_id: "v-1", name: "Main St Diesel", phone: "+15555550103", address: null, city: null, state: null, zip_code: null, archived_at: null }],
      fleetpal_vendors: [{ fleetpal_id: "v-1", name: "Main St Diesel" }],
      fleetpal_work_orders: [
        { fleetpal_id: "wo-open", number: 5228, reference_number: null, status: "OPEN", vendor_created_at: "2026-11-01T00:00:00Z" },
        { fleetpal_id: "wo-gone", number: 5229, reference_number: null, status: "CANCELED", vendor_created_at: "2026-11-01T00:00:00Z" },
      ],
      fleetpal_purchase_orders: [
        { fleetpal_id: "po-1", number: 900, reference_number: null, status: "OPEN", work_order_fleetpal_id: "wo-open", closed_on: null, canceled_on: null, vendor_created_at: "2026-11-02T00:00:00Z" },
      ],
      fleetpal_po_invoices: [{ invoice_number: "inv-100", vendor_created_at: "2026-11-20T00:00:00Z" }],
    },
  });
}

describe("billMatchSources", () => {
  it("reads every table filtered on the org, and offers only live units", async () => {
    const rec = recorder();
    const base = await readBillMatchBase(rec.client, ORG);
    const src = billMatchSources(rec.client, ORG, base, { alreadySettled: false });
    expect(src.units.map((u) => u.fleetpalId)).toEqual(["u-1"]);
    expect(await src.openPaperwork("u-1", "s-1")).toEqual([
      { workOrderFleetpalId: "wo-open", workOrderNumber: "5228", workOrderReference: null, purchaseOrderFleetpalId: "po-1", purchaseOrderNumber: "900", purchaseOrderReference: null },
    ]);
    expect(await src.invoiceNumbersAtStore("s-1")).toEqual(["INV100"]);
    expect([...(await src.ourNumbers(["5228", "4011423699"]))]).toEqual(["5228"]);
    expectOrgScoped(rec, ORG);
  });

  it("as of a past instant, counts only what existed then: a unit archived later is live, an invoice entered later is not", async () => {
    const rec = recorder();
    const src = billMatchSources(rec.client, ORG, await readBillMatchBase(rec.client, ORG), { alreadySettled: false, asOf: "2026-11-10T00:00:00Z" });
    expect(src.units.map((u) => u.fleetpalId)).toEqual(["u-1"]);
    expect(await src.invoiceNumbersAtStore("s-1")).toEqual([]);
    const early = billMatchSources(rec.client, ORG, await readBillMatchBase(rec.client, ORG), { alreadySettled: false, asOf: "2026-09-01T00:00:00Z" });
    expect(early.units.map((u) => u.fleetpalId)).toEqual(["u-1", "u-old"]);
    expect(await early.openPaperwork("u-1", "s-1")).toEqual([]);
  });
});
