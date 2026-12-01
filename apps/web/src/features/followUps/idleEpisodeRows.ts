import {
  IDLE_EPISODE_DECISION_LABELS,
  IDLE_EPISODE_DECISIONS,
  IDLE_EPISODE_END_LABELS,
  idleHoldLabel,
  matchesRecordSearch,
  type IdleEpisodeDecisionValue,
  formatDisplayDateTime,
  type IdleEpisodeLine,
} from "@silvicom/shared";
import type { BadgeTone } from "@/lib/badges";

/**
 * Follow-ups › Idling — how one idle stop reads in the tab (IDLE-TEXTS-PLAN IT4, D-IT11). Pure, so the
 * words are tested without mounting the page. The words are the contract's (`IDLE_EPISODE_*_LABELS`,
 * the gate's `IDLE_TEXT_HOLDS`), never restated here.
 */

const DECISION_TONE: Record<IdleEpisodeDecisionValue, BadgeTone> = {
  watching: "neutral",
  would_text: "info",
  texted: "success",
  held: "caution",
};

export interface IdleDecisionBadge {
  tone: BadgeTone;
  text: string;
}

/** "Would text" / "Texted" / "Held" / "Idling" — the contract's words, one tone each. */
export function idleDecisionBadge(e: Pick<IdleEpisodeLine, "decision">): IdleDecisionBadge {
  return { tone: DECISION_TONE[e.decision], text: IDLE_EPISODE_DECISION_LABELS[e.decision] };
}

/**
 * The sentence under the badge: why it is held, or — once a text is decided — why nothing more goes now,
 * then how the stop ended. "Waiting at a pickup or delivery · Drove off".
 */
export function idleDecisionNote(e: Pick<IdleEpisodeLine, "decision" | "holdReason" | "endReason" | "texts">): string | null {
  const parts: string[] = [];
  const first = e.texts.find((t) => t.mode !== "failed");
  if (first) parts.push(`First text ${formatDisplayDateTime(first.at)}`);
  // "Idling, not long enough yet" says nothing the "Idling" badge does not.
  if (e.holdReason && e.holdReason !== "counting") parts.push(idleHoldLabel(e.holdReason)!);
  if (e.texts.length > 1) parts.push(`${e.texts.length} texts`);
  if (e.endReason) parts.push(IDLE_EPISODE_END_LABELS[e.endReason]);
  return parts.length ? parts.join(" · ") : null;
}

/** "1 h 25 min" — idle stops run from 15 minutes to a whole night. */
export function idleMinutesLabel(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** Where the truck stood: the state, and a map link to the point (the stop has no address of its own). */
export function idlePlaceHref(e: Pick<IdleEpisodeLine, "lat" | "lng">): string {
  return `https://www.google.com/maps/search/?api=1&query=${e.lat.toFixed(5)},${e.lng.toFixed(5)}`;
}

/** The house search rule (`matchesRecordSearch`): the truck as a unit, the rest as words, the phone by digits. */
export function matchesIdleSearch(e: IdleEpisodeLine, needle: string): boolean {
  return matchesRecordSearch(needle, {
    units: [e.unit],
    names: [e.driverName, e.state, idleHoldLabel(e.holdReason)],
    phones: [e.driverPhone],
  });
}

export function idleSortValue(e: IdleEpisodeLine, key: string): unknown {
  if (key === "unit") return e.unit ?? "";
  if (key === "driver") return e.driverName ?? "";
  if (key === "minutes") return e.idleMinutes;
  return e.idleSince;
}

/**
 * The line above the list, as the desk's "Needs call 3 · Call back 1": each decision with its count, in
 * the contract's order, the ones with none left out. "Would text 6 · Held 4 · Idling 2".
 */
export function idleDecisionSummary(episodes: readonly Pick<IdleEpisodeLine, "decision">[]): { decision: IdleEpisodeDecisionValue; label: string; count: number }[] {
  return IDLE_EPISODE_DECISIONS.map((d) => ({ decision: d, label: IDLE_EPISODE_DECISION_LABELS[d], count: episodes.filter((e) => e.decision === d).length })).filter((s) => s.count > 0);
}

/** Under the minutes: a stop still going says so, so "45 min" is not read as how long it lasted. */
export function idleRunningLabel(e: Pick<IdleEpisodeLine, "endedAt">): string | null {
  return e.endedAt ? null : "Still idling";
}
