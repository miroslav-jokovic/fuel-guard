import { OPS_MODE_RANK, orgPlaybookMode, type OpsMode } from "../modes.js";

/**
 * Who messages an idling truck's driver: idle texts (IDLE-TEXTS-PLAN IT5) or the orchestrator's `idling`
 * playbook — never both (OPERATIONS-ORCHESTRATOR-PLAN D-ORC17), and the handover is ONE-WAY (D-ORC45, Q-ORC18;
 * steps ORC-P2, ORC-P2b).
 *
 * ── ONE-WAY, FOR THE WHOLE ORG ────────────────────────────────────────────────────────────────────
 * Once the playbook has been at `confirm` or above for an org — now, or at any time before, as the append-only
 * `ops_promotions` record says (`playbookEverPastWatch`, modules/ops) — idle texts' send path is frozen in that
 * org for good: it judges nothing and records `handed_to_playbook` on each stop, which the episode tier
 * (`idleEpisodeTier.ts`) still steps as the playbook's signal. A demotion, the breaker (`policy:ops-breaker`),
 * the org's cap or the platform kill switch never hands sending back: a kill switch that silences one sender and
 * wakes another is a partial kill switch (plan §3, 2026-12-03). Deleting idle texts' send code is D-ORC45's later
 * act, a month after idling runs `act` fleet-wide.
 *
 * *Why the whole org and not truck by truck (P2 built it per truck):* per truck, a holdout truck had to be kept
 * "Watch only" by a rule of its own, a truck dropped from the pilot went back to idle texts, and the kill switch
 * handed the pilot back — three ways a driver could start getting messages from the other sender after the
 * owner promoted. Frozen per org, the holdout and the rest of the fleet are simply untreated until the owner
 * widens the pilot (`pilot: all`, D-ORC34), which is what a measured pilot needs (D-ORC44).
 *
 * ── NEVER BOTH ────────────────────────────────────────────────────────────────────────────────────
 * The runner may prepare or send a message only where `effectiveMode` gives `confirm` or `act`, which needs the
 * org's own mode at `confirm` or above (runner.ts `actOne`). That alone hands the org over here, before the
 * promotions record is even read, so the two cannot both message a driver if that read lags
 * (idlingHandover.test.ts "never both").
 *
 * Pure: the switches and the record are arguments.
 */

export type IdleTextsRole = "idle_texts" | "playbook";

/** The switches the runner reads (`OpsStore.readSwitches`) that decide the org's own mode. */
export interface IdlingSwitches {
  playbookMode: OpsMode | null;
  orgCap: OpsMode | null;
}

/** Has the org handed idling over: the playbook past Watch now, or ever (`everPastWatch`, the promotions record). */
export function idlingHandedOver(sw: IdlingSwitches, everPastWatch: boolean): boolean {
  return everPastWatch || OPS_MODE_RANK[orgPlaybookMode(sw.playbookMode, sw.orgCap)] >= OPS_MODE_RANK.confirm;
}

/** Who has the org's idling drivers this minute. */
export function idleTextsRole(sw: IdlingSwitches, everPastWatch: boolean): IdleTextsRole {
  return idlingHandedOver(sw, everPastWatch) ? "playbook" : "idle_texts";
}
