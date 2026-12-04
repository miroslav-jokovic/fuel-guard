import { describe, expect, it } from "vitest";
import { ORG_CALL_LINES, orgCallLines } from "./org.js";

describe("orgCallLines (DF-8, S8c)", () => {
  it("lists only the lines the office set, in catalogue order", () => {
    expect(orgCallLines({ payroll_phone_e164: "+13125550199", dispatch_phone_e164: "+13125550100", safety_phone_e164: null })).toEqual([
      { key: "dispatch", label: "Dispatch", phone: "+13125550100" },
      { key: "payroll", label: "Payroll", phone: "+13125550199" },
    ]);
    expect(orgCallLines(null)).toEqual([]);
    expect(orgCallLines({ dispatch_phone_e164: "" })).toEqual([]);
  });
  it("names one column per line (0709, 0712)", () => {
    expect(ORG_CALL_LINES.map((l) => l.column)).toEqual(["dispatch_phone_e164", "safety_phone_e164", "payroll_phone_e164"]);
  });
});
