import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY } from "../../capabilities/index.js";
import { effectiveMode, OPS_MODES, orgPlaybookMode, type OpsMode } from "../modes.js";
import { idlingPlaybook } from "./idling.js";
import { idleTextsRole, idlingVehicleMode, type IdlingSwitches } from "./idlingHandover.js";

// ORC-P2, D-ORC17: idle texts stops writing for a truck once the idling playbook takes it over, and the two never
// both message one driver. The runner's side is asked here exactly as runner.ts `actOne` asks it — effectiveMode
// over the same switches, per declared action — so the test pins the HANDOVER against the runner, not against a
// copy of the handover.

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

describe("idle texts → idling playbook handover (ORC-P2, D-ORC17)", () => {
  it("never both: for every switch, mode, cap, pilot and holdout, a truck the runner may message is never idle texts' to send", () => {
    let combos = 0;
    let handedOver = 0;
    for (const sw of everySwitch()) {
      for (const v of VEHICLES) {
        combos += 1;
        const role = idleTextsRole(sw, v);
        const idleTextsMaySend = role === "idle_texts";
        expect(runnerSends(sw, v) && idleTextsMaySend, JSON.stringify({ sw, v })).toBe(false);
        // …and never neither by accident: when the runner may not send, idle texts keeps the truck (Watch only for
        // a holdout under a promoted playbook, which is untreated on purpose).
        if (!runnerSends(sw, v)) expect(role).not.toBe("playbook");
        if (role === "playbook") handedOver += 1;
      }
    }
    expect(combos).toBe(2 * 5 * 5 * 2 * 2 * 2 * 3);
    expect(handedOver).toBeGreaterThan(0);
  });

  it("idle texts keeps working while the playbook is in Watch, off, or switched off by either kill switch", () => {
    const base: IdlingSwitches = { globalDisabled: false, playbookMode: "watch", orgCap: null, pilotVehicleIds: [PILOT], holdoutVehicleIds: [HOLDOUT] };
    for (const sw of [base, { ...base, playbookMode: null }, { ...base, playbookMode: "off" as const }, { ...base, playbookMode: "act" as const, globalDisabled: true }, { ...base, playbookMode: "act" as const, orgCap: "watch" as const }]) {
      for (const v of VEHICLES) expect(idleTextsRole(sw, v)).toBe("idle_texts");
    }
  });

  it("past Watch, the pilot is the playbook's, the holdout is idle texts' in Watch only, and the rest of the fleet stays idle texts'", () => {
    for (const mode of ["confirm", "act"] as const) {
      const sw: IdlingSwitches = { globalDisabled: false, playbookMode: mode, orgCap: null, pilotVehicleIds: [PILOT], holdoutVehicleIds: [HOLDOUT] };
      expect(idleTextsRole(sw, PILOT)).toBe("playbook");
      expect(idleTextsRole(sw, HOLDOUT)).toBe("watch_only");
      expect(idleTextsRole(sw, OTHER)).toBe("idle_texts");
      expect(idlingVehicleMode(sw, PILOT)).toBe(mode);
    }
  });

  it("an empty pilot list is nobody (D-ORC34): every truck stays idle texts'; only pilot: all hands over every truck but the holdout", () => {
    const sw: IdlingSwitches = { globalDisabled: false, playbookMode: "act", orgCap: null, pilotVehicleIds: [], holdoutVehicleIds: [HOLDOUT] };
    expect(idleTextsRole(sw, OTHER)).toBe("idle_texts");
    expect(idleTextsRole(sw, PILOT)).toBe("idle_texts");
    const all = { ...sw, pilotAll: true };
    expect(idleTextsRole(all, OTHER)).toBe("playbook");
    expect(idleTextsRole(all, PILOT)).toBe("playbook");
    expect(idleTextsRole(all, HOLDOUT)).toBe("watch_only");
  });
});
