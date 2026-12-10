import { describe, expect, it } from "vitest";
import { repairsPlaybook } from "./repairs.js";
import { repairsCasesPlaybook } from "./repairsCases.js";
import { REPAIRS_CASES_KEY, REPAIRS_PLAYBOOK_KEY, REPAIRS_POLICY } from "./repairsSignals.js";

describe("repairs_cases — the detectors' own switch (audit R#3)", () => {
  it("is a different key from the worker's, so automatic cases and driver texts switch apart", () => {
    expect(repairsCasesPlaybook.key).toBe(REPAIRS_CASES_KEY);
    expect(REPAIRS_CASES_KEY).not.toBe(REPAIRS_PLAYBOOK_KEY);
    expect(repairsPlaybook.key).toBe(REPAIRS_PLAYBOOK_KEY);
  });

  it("keeps the cases the road worker's: they still open as policy:repairs", () => {
    expect(REPAIRS_POLICY).toBe("policy:repairs");
  });

  it("declares no action, so nothing the runner could plan or send", () => {
    expect(repairsCasesPlaybook.actions).toEqual([]);
    expect(repairsCasesPlaybook.escalation).toEqual([]);
  });

  it("is judged on trucks (pilot and holdout lists apply before it can leave Shadow, D-ORC34)", () => {
    expect(repairsCasesPlaybook.vehicleSubjects ?? true).toBe(true);
  });
});
