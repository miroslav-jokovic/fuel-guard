import { ACTION_REGISTRY } from "../../capabilities/index.js";
import { effectiveMode, OPS_MODE_RANK, orgPlaybookMode, type OpsMode } from "../modes.js";
import { idlingPlaybook } from "./idling.js";

/**
 * Who messages an idling truck's driver: idle texts (IDLE-TEXTS-PLAN IT5) or the orchestrator's `idling`
 * playbook — never both (OPERATIONS-ORCHESTRATOR-PLAN D-ORC17, step ORC-P2).
 *
 * ── ONE ANSWER, DERIVED FROM THE RUNNER'S OWN ─────────────────────────────────────────────────────
 * The runner decides, per action and per truck, the mode it may act in: `effectiveMode` over the switches it
 * reads before every action (D-ORC11). Idle texts asks the SAME function of the SAME switches here, so the two
 * cannot disagree about whose truck it is. Where the playbook's mode is `confirm` or `act` — it prepares or
 * sends a message — idle texts stands aside for that truck: it still tracks the stop (the playbook's signal is
 * idle texts' episode), and decides and records nothing for it (`handed_to_playbook`). In `watch` and `off`
 * the playbook sends nothing, so idle texts keeps working exactly as before — the parity week needs that.
 *
 * ── THE HOLDOUT STAYS UNTREATED ───────────────────────────────────────────────────────────────────
 * The holdout is kept unmessaged on purpose, to measure the pilot against (D-ORC11, Q-ORC5). The playbook holds
 * it at `watch`; idle texts, left alone, would text it, and the comparison would measure two treatments. So
 * once the playbook is past Watch for the org, a holdout truck is idle texts' at most in Watch (`watch_only`):
 * it records what it would send and sends nothing. Before that, the holdout means nothing and is not touched.
 *
 * ── WHAT IT DOES NOT COVER, AND WHAT DOES ─────────────────────────────────────────────────────────
 * The owner promotes between two idle-texts minutes. Whichever path sent a stop's first message, the other
 * must not send it again: each reads the other's sends for the stop (idle texts' `sent` rows, the playbook's
 * `acted` and `awaiting_confirm` steps), so a kind already sent on one path is "sent" on both.
 *
 * Pure: the switches are an argument.
 */

export type IdleTextsRole = "idle_texts" | "watch_only" | "playbook";

/** The switches the runner reads (`OpsStore.readSwitches`), minus the limits, which decide nothing here. */
export interface IdlingSwitches {
  globalDisabled: boolean;
  playbookMode: OpsMode | null;
  orgCap: OpsMode | null;
  pilotVehicleIds: readonly string[];
  holdoutVehicleIds: readonly string[];
  /** `pilot: all` (D-ORC34, ORC-K5): an explicit owner act. Without it an empty pilot list is nobody. */
  pilotAll?: boolean;
}

/**
 * The highest mode any of the playbook's actions runs in for this truck — exactly what the runner computes
 * before each action (runner.ts `actOne`). The highest, because ONE action past Watch is a message the playbook
 * may send.
 */
export function idlingVehicleMode(sw: IdlingSwitches, vehicleId: string): OpsMode {
  const orgMode = orgPlaybookMode(sw.playbookMode, sw.orgCap);
  let best: OpsMode = "off";
  for (const key of idlingPlaybook.actions) {
    const action = ACTION_REGISTRY[key];
    if (!action) throw new Error(`idling declares "${key}", which is not in ACTION_REGISTRY`);
    const m = effectiveMode({
      globalDisabled: sw.globalDisabled,
      orgMode,
      pilotVehicleIds: sw.pilotVehicleIds,
      holdoutVehicleIds: sw.holdoutVehicleIds,
      pilotAll: sw.pilotAll,
      vehicleId,
      actionRisk: action.risk,
    });
    if (OPS_MODE_RANK[m] > OPS_MODE_RANK[best]) best = m;
  }
  return best;
}

/** Who has this truck's driver this minute. */
export function idleTextsRole(sw: IdlingSwitches, vehicleId: string): IdleTextsRole {
  if (OPS_MODE_RANK[idlingVehicleMode(sw, vehicleId)] >= OPS_MODE_RANK.confirm) return "playbook";
  const promoted = !sw.globalDisabled && OPS_MODE_RANK[orgPlaybookMode(sw.playbookMode, sw.orgCap)] >= OPS_MODE_RANK.confirm;
  if (promoted && sw.holdoutVehicleIds.includes(vehicleId)) return "watch_only";
  return "idle_texts";
}
