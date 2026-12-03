import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY } from "../../capabilities/index.js";
import { effectiveMode, OPS_MODES, orgPlaybookMode, type OpsMode } from "../modes.js";
import { idlingPlaybook } from "./idling.js";
import { idleTextsRole, idlingVehicleMode, type IdlingSwitches } from "./idlingHandover.js";

// ORC-P2, D-ORC17 and D-ORC45: idle texts stops writing once the idling playbook takes over, the two never both
// message one driver, and the handover never goes back. The runner's side is spelled out here field by field, as
// runner.ts `actOne` reads the switches — `pilotAll` included — rather than through the shared builder both
// sides now call, so a builder that dropped a field would fail here instead of agreeing with itself.

const PILOT = "v-pilot";
const HOLDOUT = "v-holdout";
const OTHER = "v-other";
const VEHICLES = [PILOT, HOLDOUT, OTHER];
const CAPS: (OpsMode | null)[] = [null, ...OPS_MODES];
const MODES: (OpsMode | null)[] = [null, ...OPS_MODES];

/** What the runner may do for this truck: `would_act` only (watch), or prepare/send a message. */
function runnerSends(sw: IdlingSwitches, vehicleId: string): boolean {
  return idlingPlaybook.actions.some((key) => {
    const m = effectiveMode({
      globalDisabled: sw.globalDisabled,
      orgMode: orgPlaybookMode(sw.playbookMode, sw.orgCap),
      pilotVehicleIds: sw.pilotVehicleIds,
      holdoutVehicleIds: sw.holdoutVehicleIds,
      pilotAll: sw.pilotAll,
      vehicleId,
      actionRisk: ACTION_REGISTRY[key]!.risk,
    });
    return m === "confirm" || m === "act";
  });
}

function* everySwitch(): Generator<IdlingSwitches> {
  for (const globalDisabled of [false, true])
    for (const playbookMode of MODES)
      for (const orgCap of CAPS)
        for (const pilotVehicleIds of [[], [PILOT]])
          for (const holdoutVehicleIds of [[], [HOLDOUT]])
            for (const pilotAll of [false, true]) yield { globalDisabled, playbookMode, orgCap, pilotVehicleIds, holdoutVehicleIds, pilotAll };
}

const base: IdlingSwitches = { globalDisabled: false, playbookMode: "watch", orgCap: null, pilotVehicleIds: [PILOT], holdoutVehicleIds: [HOLDOUT], pilotAll: false };

describe("idle texts → idling playbook handover (ORC-P2, D-ORC17, D-ORC45)", () => {
  it("the runner and idle texts never both own a truck, for every switch, mode, cap, pilot, holdout, fleet-wide pilot and promotion history", () => {
    let combos = 0;
    let handedOver = 0;
    for (const sw of everySwitch()) {
      for (const promoted of [false, true]) {
        for (const v of VEHICLES) {
          combos += 1;
          const role = idleTextsRole({ switches: sw, handedOver: promoted }, v);
          expect(runnerSends(sw, v) && role === "idle_texts", JSON.stringify({ sw, promoted, v })).toBe(false);
          // Before any promotion, idle texts keeps every truck the runner may not message: nobody is dropped.
          if (!promoted && !runnerSends(sw, v)) expect(role).toBe("idle_texts");
          if (role === "playbook") handedOver += 1;
        }
      }
    }
    expect(combos).toBe(2 * 5 * 5 * 2 * 2 * 2 * 2 * 3);
    expect(handedOver).toBeGreaterThan(0);
  });

  it("a fleet-wide pilot (`pilotAll`) past Watch takes every truck but the holdout, as the runner reads it", () => {
    const sw: IdlingSwitches = { ...base, playbookMode: "act", pilotVehicleIds: [], pilotAll: true };
    expect(idleTextsRole({ switches: sw, handedOver: false }, OTHER)).toBe("playbook");
    expect(idlingVehicleMode(sw, OTHER)).toBe("act");
    expect(idlingVehicleMode(sw, HOLDOUT)).toBe("watch");
  });

  it("idle texts keeps working while the playbook is in Watch, off, or switched off, and has never been promoted", () => {
    for (const sw of [base, { ...base, playbookMode: null }, { ...base, playbookMode: "off" as const }, { ...base, playbookMode: "act" as const, globalDisabled: true }, { ...base, playbookMode: "act" as const, orgCap: "watch" as const }]) {
      for (const v of VEHICLES) expect(idleTextsRole({ switches: sw, handedOver: false }, v)).toBe("idle_texts");
    }
  });

  it("one-way: once idling has reached confirm in the org, a demotion, the cap or the kill switch never hands a truck back", () => {
    for (const sw of [base, { ...base, playbookMode: "off" as const }, { ...base, globalDisabled: true }, { ...base, playbookMode: "act" as const, orgCap: "off" as const }]) {
      for (const v of VEHICLES) expect(idleTextsRole({ switches: sw, handedOver: true }, v)).toBe("playbook");
    }
  });

  it("an empty pilot list without the fleet-wide act is nobody (D-ORC34): before a promotion, idle texts keeps every truck", () => {
    const sw: IdlingSwitches = { ...base, playbookMode: "act", pilotVehicleIds: [] };
    for (const v of VEHICLES) expect(idleTextsRole({ switches: sw, handedOver: false }, v)).toBe("idle_texts");
  });
});
