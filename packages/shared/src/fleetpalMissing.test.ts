import { describe, expect, it } from "vitest";
import { fleetpalMissing, type FleetpalProgress } from "./fleetpalWriteContract.js";

// D-RW63 (audit 2026-12-09, F#1/W#1): a repair work order is done only when FleetPal holds everything it needs.
const order = (over: Partial<FleetpalProgress> = {}, fleetpal: Partial<FleetpalProgress["fleetpal"]> = {}): FleetpalProgress => ({
  status: "approved",
  workPlace: "vendor",
  jobLineCount: 2,
  hasBill: true,
  ...over,
  fleetpal: { workOrderId: null, purchaseOrderId: null, invoiceId: null, jobIds: {}, ...fleetpal },
});

describe("fleetpalMissing (D-RW63)", () => {
  it("an approved store repair with a bill and nothing in FleetPal lacks every step, in the composite's order", () => {
    expect(fleetpalMissing(order())).toEqual(["work_order", "job_line_1", "job_line_2", "purchase_order", "invoice", "bill_file", "completion"]);
  });

  it("an office's work order stored at draft is NOT done: its jobs, purchase order and bill are still missing", () => {
    expect(fleetpalMissing(order({}, { workOrderId: "wo-1" }))).toEqual(["job_line_1", "job_line_2", "purchase_order", "invoice", "bill_file", "completion"]);
  });

  it("a bill attached after the work order was recorded still needs its invoice, file and completion", () => {
    const o = order({ status: "in_fleetpal" }, { workOrderId: "wo-1", purchaseOrderId: "po-1", jobIds: { "0": "j-1", "1": "j-2" } });
    expect(fleetpalMissing(o)).toEqual(["invoice", "bill_file", "completion"]);
  });

  it("an invoice recorded but the order not completed still lacks the file and the completion", () => {
    const o = order({ status: "in_fleetpal" }, { workOrderId: "wo-1", purchaseOrderId: "po-1", invoiceId: "inv-1", jobIds: { "0": "j-1", "1": "j-2" } });
    expect(fleetpalMissing(o)).toEqual(["bill_file", "completion"]);
  });

  it("a completed order lacks nothing", () => {
    expect(fleetpalMissing(order({ status: "completed" }))).toEqual([]);
  });

  it("an own-shop order without a bill is done once its work order and every job line are recorded — it has no purchase order", () => {
    const o = order({ status: "in_fleetpal", workPlace: "own_shop", hasBill: false }, { workOrderId: "wo-1", jobIds: { "0": "j-1", "1": "j-2" } });
    expect(fleetpalMissing(o)).toEqual([]);
  });

  it("a run stopped after one job line is not done: the other line is named by its 1-based number", () => {
    const o = order({ status: "in_fleetpal", workPlace: "own_shop", hasBill: false }, { workOrderId: "wo-1", jobIds: { "0": "j-1" } });
    expect(fleetpalMissing(o)).toEqual(["job_line_2"]);
  });
});
