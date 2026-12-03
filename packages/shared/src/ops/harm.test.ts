import { describe, expect, it } from "vitest";
import { checkHarm, harmCheckStepKey, OPS_HARM_KINDS, OPS_MACHINE_HARM_KINDS, type OpsHarmCheckInput } from "./harm.js";

const clean: OpsHarmCheckInput = {
  driverFacing: true,
  recipientDriverId: "d-1",
  facts: { optedOut: false, outsideWindow: false, driving: false, hosDriverId: "d-1", inShop: false },
  engine: { priorSendsForStep: 0, today: { driver: 1, org: 1 }, limits: { perDriverPerDay: 4, perOrgPerDay: 600 } },
};

describe("checkHarm — the machine half of D-ORC33 (ORC-K5)", () => {
  it("a send that breaks nothing is clean, and every machine kind was checked", () => {
    expect(checkHarm(clean)).toEqual({ harmful: [], unchecked: [] });
  });

  it.each([
    ["after_opt_out", { facts: { ...clean.facts, optedOut: true } }],
    ["quiet_hours", { facts: { ...clean.facts, outsideWindow: true } }],
    ["driving", { facts: { ...clean.facts, driving: true } }],
    ["wrong_driver", { facts: { ...clean.facts, hosDriverId: "d-2" } }],
    ["wrong_driver", { facts: { ...clean.facts, hosDriverId: null } }],
    ["in_shop", { facts: { ...clean.facts, inShop: true } }],
    ["duplicate", { engine: { ...clean.engine, priorSendsForStep: 1 } }],
    ["limit_exceeded", { engine: { ...clean.engine, today: { driver: 5, org: 5 } } }],
    ["limit_exceeded", { engine: { ...clean.engine, today: { driver: null, org: 601 } } }],
  ] as const)("flags %s", (kind, change) => {
    expect(checkHarm({ ...clean, ...change } as OpsHarmCheckInput).harmful).toEqual([kind]);
  });

  it("a fact the playbook did not see is UNCHECKED, never assumed fine", () => {
    expect(checkHarm({ ...clean, facts: {} })).toEqual({ harmful: [], unchecked: ["after_opt_out", "quiet_hours", "driving", "wrong_driver", "in_shop"] });
    expect(checkHarm({ ...clean, recipientDriverId: null }).unchecked).toEqual(["wrong_driver"]);
  });

  it("a send that reaches no driver is judged only on duplicate and limits", () => {
    expect(checkHarm({ ...clean, driverFacing: false, facts: {} })).toEqual({ harmful: [], unchecked: [] });
    expect(checkHarm({ ...clean, driverFacing: false, engine: { ...clean.engine, priorSendsForStep: 2 } }).harmful).toEqual(["duplicate"]);
  });

  it("reports several kinds at once, in the declared order", () => {
    const out = checkHarm({ ...clean, facts: { ...clean.facts, inShop: true, optedOut: true }, engine: { ...clean.engine, priorSendsForStep: 1 } });
    expect(out.harmful).toEqual(["after_opt_out", "in_shop", "duplicate"]);
  });

  it("nine kinds, seven of them the machine's (Q-ORC14)", () => {
    expect(OPS_HARM_KINDS).toHaveLength(9);
    expect(OPS_MACHINE_HARM_KINDS).toHaveLength(7);
  });

  it("a harm check's step key is its own, within 0691's 63 characters", () => {
    expect(harmCheckStepKey("first")).toBe("harm_first");
    expect(harmCheckStepKey("a".repeat(63))).toHaveLength(63);
  });
});
