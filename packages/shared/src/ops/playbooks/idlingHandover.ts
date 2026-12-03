import { ACTION_REGISTRY } from "../../capabilities/index.js";
import { effectiveMode, modeInputsFromSwitches, OPS_MODE_RANK, type OpsMode, type OpsModeSwitches } from "../modes.js";
import { idlingPlaybook } from "./idling.js";

/**
 * Who messages an idling truck's driver: idle texts (IDLE-TEXTS-PLAN IT5) or the orchestrator's `idling`
 * playbook — never both (OPERATIONS-ORCHESTRATOR-PLAN D-ORC17, step ORC-P2), and never back (D-ORC45).
 *
 * ── ONE-WAY, PER ORG (D-ORC45, Q-ORC18) ───────────────────────────────────────────────────────────
 * Once `idling` has reached `confirm` in an org — any `ops_promotions` row to `confirm` or `act`, read by the
 * caller and passed in as `handedOver` — idle texts' send path is frozen THERE for good: every stop is recorded
 * `handed_to_playbook` and nothing is decided, recorded as a would-text, or sent. A demotion, the breaker or a
 * kill switch never hands sending back: a kill switch that silences one sender and wakes another is a partial
 * kill switch (research §3). Idle texts still steps the episodes, because they are the playbook's signal until
 * P2b moves the detector into its own tier.
 *
 * ── AND BEFORE THE FIRST PROMOTION, DERIVED FROM THE RUNNER'S OWN ─────────────────────────────────
 * The runner decides, per action and per truck, the mode it may act in: `effectiveMode` over the switches it
 * reads before every action (D-ORC11), its inputs built by `modeInputsFromSwitches`. This file builds them THERE
 * too, `pilotAll` included, so a truck the runner may message (`confirm` or `act`) is the playbook's even if the
 * promotion record were somehow not yet read. In Watch and off the playbook sends nothing, and idle texts keeps
 * working exactly as before — the parity week needs that.
 *
 * The holdout needs no case of its own: the playbook cannot be past Watch without a promotion, and after one
 * idle texts sends to nobody in the org, so the holdout stays untreated.
 *
 * Pure: the switches and the promotion fact are arguments.
 */

export type IdleTextsRole = "idle_texts" | "playbook";

/** The runner's switches (`OpsStore.readSwitches`), as `effectiveMode` reads them. */
export type IdlingSwitches = OpsModeSwitches;

/**
 * The highest mode any of the playbook's actions runs in for this truck — exactly what the runner computes
 * before each action (runner.ts `actOne`). The highest, because ONE action past Watch is a message the playbook
 * may send.
 */
export function idlingVehicleMode(sw: IdlingSwitches, vehicleId: string): OpsMode {
  let best: OpsMode = "off";
  for (const key of idlingPlaybook.actions) {
    const action = ACTION_REGISTRY[key];
    if (!action) throw new Error(`idling declares "${key}", which is not in ACTION_REGISTRY`);
    const m = effectiveMode(modeInputsFromSwitches(sw, vehicleId, action.risk));
    if (OPS_MODE_RANK[m] > OPS_MODE_RANK[best]) best = m;
  }
  return best;
}

/** Who has this truck's driver this minute. `handedOver`: idling has ever reached `confirm` in this org. */
export function idleTextsRole(h: { switches: IdlingSwitches; handedOver: boolean }, vehicleId: string): IdleTextsRole {
  if (h.handedOver) return "playbook";
  return OPS_MODE_RANK[idlingVehicleMode(h.switches, vehicleId)] >= OPS_MODE_RANK.confirm ? "playbook" : "idle_texts";
}
