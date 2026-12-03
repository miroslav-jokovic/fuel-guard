import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY } from "../../capabilities/index.js";
import { effectiveMode, OPS_MODES, orgPlaybookMode, type OpsMode } from "../modes.js";
import { idlingPlaybook } from "./idling.js";
import { idleTextsRole, idlingHandedOver } from "./idlingHandover.js";

// D-ORC17 + D-ORC45 (ORC-P2, ORC-P2b): idle texts and the idling playbook never both message a driver, and once the
// org handed idling over, idle texts never takes it back. The runner's side is asked here exactly as runner.ts
// `actOne` asks it — effectiveMode over the same switches, per declared action — so the test pins the HANDOVER
// against the runner, not against a copy of the handover.

const PILOT = "v-pilot";
const HOLDOUT = "v-holdout";
const OTHER = "v-other";
const VEHICLES = [PILOT, HOLDOUT, OTHER];
const MODES: (OpsMode | null)[] = [null, ...OPS_MODES];

interface Switches {
  globalDisabled: boolean;
  playbookMode: OpsMode | null;
  orgCap: OpsMode | null;
  pilotVehicleIds: string[];
  holdoutVehicleIds: string[];
  pilotAll: boolean;
}

/** What the runner may do for this truck: prepare or send a message (confirm/act), or only record (watch). */
function runnerSends(sw: Switches, vehicleId: string): boolean {
  return idlingPlaybook.actions.some((key) => {
    const m = effectiveMode({ ...sw, orgMode: orgPlaybookMode(sw.playbookMode, sw.orgCap), vehicleId, actionRisk: ACTION_REGISTRY[key]!.risk });
    return m === "confirm" || m === "act";
  });
}

function* everySwitch(): Generator<Switches> {
  for (const globalDisabled of [false, true])
    for (const playbookMode of MODES)
      for (const orgCap of MODES)
        for (const pilotVehicleIds of [[], [PILOT]])
          for (const holdoutVehicleIds of [[], [HOLDOUT]])
            for (const pilotAll of [false, true]) yield { globalDisabled, playbookMode, orgCap, pilotVehicleIds, holdoutVehicleIds, pilotAll };
}

describe("idle texts → idling playbook handover (ORC-P2b, D-ORC45: one-way)", () => {
  it("never both: for every switch, mode, cap, pilot, holdout and promotion record, a truck the runner may message is never idle texts' to send", () => {
    let combos = 0;
    let runnerMay = 0;
    for (const sw of everySwitch()) {
      for (const ever of [false, true]) {
        for (const v of VEHICLES) {
          combos += 1;
          if (!runnerSends(sw, v)) continue;
          runnerMay += 1;
          expect(idleTextsRole(sw, ever), JSON.stringify({ sw, ever, v })).toBe("playbook");
        }
      }
    }
    expect(combos).toBe(2 * 5 * 5 * 2 * 2 * 2 * 2 * 3);
    expect(runnerMay).toBeGreaterThan(0);
  });

  it("one-way: once idling has been past Watch, idle texts never takes the org back — not on a demotion, the breaker, the org's cap or the platform kill switch (Q-ORC18)", () => {
    for (const playbookMode of MODES) {
      for (const orgCap of MODES) expect(idleTextsRole({ playbookMode, orgCap }, true)).toBe("playbook");
    }
  });

  it("past Watch now hands the org over before any promotion record is read", () => {
    expect(idlingHandedOver({ playbookMode: "confirm", orgCap: null }, false)).toBe(true);
    expect(idlingHandedOver({ playbookMode: "act", orgCap: "confirm" }, false)).toBe(true);
  });

  it("idle texts keeps every truck while the playbook has never been past Watch: off, watch, or held to watch by the org's cap", () => {
    for (const sw of [{ playbookMode: null, orgCap: null }, { playbookMode: "off" as const, orgCap: null }, { playbookMode: "watch" as const, orgCap: null }, { playbookMode: "act" as const, orgCap: "watch" as const }]) {
      expect(idleTextsRole(sw, false)).toBe("idle_texts");
    }
  });
});
