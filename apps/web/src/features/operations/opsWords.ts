import type { OpsMode, OpsPlaybookSettingsView, OpsSwitchPosition } from "@silvicom/shared";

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

/**
 * Which trucks a worker reaches (D-ORC64), read the way the runner reads it (`effectiveMode`, shared ops/modes.ts):
 * - Off (the switch, or the platform's `ops.disabled`) — none.
 * - Shadow — every truck: in `watch` the pilot list is never read, so Shadow measures the whole fleet ("Trucks: No
 *   trucks yet" for a worker in Shadow was wrong, coordinator's check of PR 3075, 12-05).
 * - On — the pilot list: the whole fleet when the owner chose it (`pilotAll`), else the trucks on it; a truck off the
 *   list is lowered to Shadow there.
 */
export function vehicleListWords(v: Pick<OpsPlaybookSettingsView, "settings" | "effective" | "global">): string {
  if (v.global.disabled || v.effective.mode === "off") return "None (Off)";
  if (v.effective.mode === "watch") return "All trucks (Shadow)";
  if (v.settings.pilotAll) return "Every truck";
  const n = v.settings.pilotVehicleIds.length;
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

/**
 * The switch as a badge (contract §4.3: a state is a badge, never a sentence): Off neutral, Shadow info — it runs and
 * records, sending nothing — On success; a v1 `confirm` row has no position and reads as a caution to be moved.
 */
export const SWITCH_BADGE: Record<OpsSwitchPosition | "none", { text: string; tone: "neutral" | "info" | "success" | "caution" }> = {
  off: { text: "Off", tone: "neutral" },
  shadow: { text: "Shadow", tone: "info" },
  on: { text: "On", tone: "success" },
  none: { text: "Confirm", tone: "caution" },
};

/**
 * ORC-I2's Shadow days as a cell: "2 of 3" — finished carrier days in Shadow since the release that put the worker in
 * Shadow, of the ones D-ORC59 asks for before On (the API's count, `readShadowDays`). "Not counted" when no release is
 * named for it, never "0 of 3", which would be a count. "Restarted" when a wrong-fact case stands since that release
 * (D-ORC118): the count waits for the release that fixes it.
 */
export function shadowDaysWords(d: NonNullable<OpsPlaybookSettingsView["shadowDays"]>): string {
  if (d.since === null) return "Not counted";
  return d.wrongFactOn ? "Restarted" : `${d.counted} of ${d.needed}`;
}

/**
 * Q-ORC36's "budget used today" as two short cells: this worker's turns ("$0.84"), and the SHARED budget every worker
 * draws on against its one ceiling ("$3.10 of $25.00", D-ORC53) — the total is what stops a turn, so it is shown.
 */
export const aiTodayOwn = (a: NonNullable<OpsPlaybookSettingsView["aiToday"]>): string => dollars(a.playbookMicroUsd);
export const aiBudgetShared = (a: NonNullable<OpsPlaybookSettingsView["aiToday"]>): string => `${dollars(a.orgMicroUsd)} of ${dollars(a.ceilingMicroUsd)}`;
export const usd = dollars;
