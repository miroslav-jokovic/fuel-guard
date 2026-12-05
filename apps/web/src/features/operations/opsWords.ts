import type { OpsMode, OpsPlaybookSettingsView } from "@silvicom/shared";

/**
 * The office's words for the orchestrator's settings screen (OPERATIONS-ORCHESTRATOR-PLAN ORC-R2b, ORC-R5b; D-ORC50).
 * The review screen's words left with it (ORC-W6). Presentation only: every fact these describe — the modes — is
 * lane K's, read from `@silvicom/shared`, and each map is typed against its source so a new mode is a compile error
 * here, not a raw key on screen.
 */

/** The switch's words (D-ORC50): `watch` is Shadow, `act` is On; `confirm` is a v1 mode no position names. */
export const OPS_MODE_WORDS: Record<OpsMode, { label: string; means: string }> = {
  off: { label: "Off", means: "Does nothing at all." },
  watch: { label: "Shadow", means: "Runs every check and records what it would do. Nothing is sent and no case is opened." },
  confirm: { label: "Confirm", means: "Prepares each action for a person to confirm before anything is sent." },
  act: { label: "On", means: "Acts on its own, within its limits." },
};

/** "stale_position" → "Stale position"; "idleMinutes" → "Idle minutes". A key's own words, never invented. */
export function keyWords(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_.-]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : key;
}

/** A playbook's name on screen. The contract declares no label (finding for lane K), so it is its key's words. */
export const playbookName = (key: string): string => keyWords(key);

/** Which trucks a worker reaches (D-ORC64): the whole fleet, its pilot list, or — with an empty list — none. */
export function vehicleListWords(s: Pick<OpsPlaybookSettingsView["settings"], "pilotAll" | "pilotVehicleIds">): string {
  if (s.pilotAll) return "Every truck";
  const n = s.pilotVehicleIds.length;
  return n === 0 ? "No trucks yet" : `${n} ${n === 1 ? "truck" : "trucks"}`;
}

const dollars = (micro: number): string => `$${(micro / 1_000_000).toFixed(2)}`;

/**
 * Q-ORC36's "budget used today": this worker's model turns and the one daily ceiling every worker shares (D-ORC53),
 * with the others' spend named when there is any, since it is the SHARED total that stops a turn.
 */
export function aiTodayWords(a: NonNullable<OpsPlaybookSettingsView["aiToday"]>): string {
  const others = a.orgMicroUsd - a.playbookMicroUsd;
  const shared = others > 0 ? ` (${dollars(a.orgMicroUsd)} with the other automations)` : "";
  return `${dollars(a.playbookMicroUsd)} of ${dollars(a.ceilingMicroUsd)} today${shared}`;
}

/**
 * D-ORC58's week on the Automations row (ORC-R5b): the six figures the briefing email states, over the seven carrier
 * days the API read with `readWorkerWeeks` — the email's own reader, so the row and the email count alike.
 */
export function weekWords(w: NonNullable<OpsPlaybookSettingsView["week"]>): string {
  const turns = `${w.fallbackTurns} ${w.fallbackTurns === 1 ? "turn" : "turns"} by the fixed rule`;
  return `${w.closedAlone} closed on its own · ${w.closedLegit} needed no action · ${w.escalated} escalated · ${w.reopened} reopened · ${turns} · AI ${dollars(w.aiCostMicroUsd)}`;
}
