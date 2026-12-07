import { describe, expect, it } from "vitest";
import { repairWorkersEnvFields } from "../../../envRepairWorkers.js";
import { repairBillReadGate } from "./repairBillReadGate.js";

describe("repairBillReadGate (RW-B1)", () => {
  it("is closed unless the operator turns repair-bill reading on (the repair workers ship off, D-RW18)", () => {
    expect(repairWorkersEnvFields.REPAIR_BILL_READING.parse(undefined)).toBe("off");
    expect(repairBillReadGate({ REPAIR_BILL_READING: "off" })).toEqual({ open: false, monthlyTokenBudget: null });
    expect(repairBillReadGate({ REPAIR_BILL_READING: "on" })).toEqual({ open: true, monthlyTokenBudget: null });
  });
});
