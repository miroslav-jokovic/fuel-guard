import { describe, expect, it } from "vitest";
import type { BillMatch } from "../../../../modules/fleetpal/index.js";
import { scoreMatch, summariseMatches, type BillTruth } from "./matchScore.js";

const truth: BillTruth = { unitFleetpalId: "u-1", storeFleetpalId: "s-1", workOrderFleetpalId: "wo-1", billNumber: "INV100" };
const found = { storeFleetpalId: "s-1", storeRung: "phone", unitFleetpalId: "u-1", unitRung: "vin", billNumber: "INV100", numberFrom: "invoice" } as const;

describe("scoreMatch", () => {
  it("scores an attach to the person's own work order right on every pick", () => {
    const s = scoreMatch({ outcome: "attach", workOrderFleetpalId: "wo-1", purchaseOrderFleetpalId: "po-1", ...found }, truth);
    expect(s).toMatchObject({ unit: "right", store: "right", workOrder: "right", billNumber: "right", wrongWrite: false });
  });

  it("counts an attach to another work order as a wrong write", () => {
    expect(scoreMatch({ outcome: "attach", workOrderFleetpalId: "wo-2", purchaseOrderFleetpalId: "po-2", ...found }, truth).wrongWrite).toBe(true);
  });

  it("counts an attach on the wrong unit as a wrong write even when the work order id is the person's", () => {
    expect(scoreMatch({ outcome: "attach", workOrderFleetpalId: "wo-1", purchaseOrderFleetpalId: "po-1", ...found, unitFleetpalId: "u-2" }, truth).wrongWrite).toBe(true);
  });

  it("counts a duplicate verdict on a bill the person entered as new as a wrong write (the bill would be dropped)", () => {
    expect(scoreMatch({ outcome: "duplicate", why: "number_at_store", ...found }, truth).wrongWrite).toBe(true);
  });

  it("keeps a wrong store inside a hand-off apart from wrong writes", () => {
    const m: BillMatch = { outcome: "hand_off", reason: "no_unit", storeFleetpalId: "s-9", storeRung: "phone", billNumber: "INV100", numberFrom: "invoice" };
    expect(scoreMatch(m, truth)).toMatchObject({ store: "wrong", unit: "none", wrongWrite: false, wrongInHandOff: true, reason: "no_unit" });
  });
});

describe("summariseMatches", () => {
  it("counts outcomes, reasons and picks", () => {
    const sum = summariseMatches([
      scoreMatch({ outcome: "attach", workOrderFleetpalId: "wo-1", purchaseOrderFleetpalId: "po-1", ...found }, truth),
      scoreMatch({ outcome: "hand_off", reason: "no_store" }, truth),
    ]);
    expect(sum).toMatchObject({
      bills: 2,
      outcomes: { attach: 1, duplicate: 0, hand_off: 1 },
      handOffReasons: { no_store: 1 },
      store: { none: 1, right: 1 },
      billNumber: { invoice: { right: 1 }, shop_work_order: {} },
      wrongWrites: 0,
    });
  });
});
