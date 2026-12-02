import {
  IDLE_CALL_AFTER_TEXT_MIN,
  IDLE_EPISODE_DECISION_LABELS,
  IDLE_EPISODE_DECISIONS,
  IDLE_EPISODE_END_LABELS,
  idleHoldLabel,
  matchesRecordSearch,
  type IdleEpisodeDecisionValue,
  formatDisplayDateTime,
  type IdleEpisodeLine,
} from "@silvicom/shared";
import type { RowTone } from "@silvicom/ui";

/**
 * Follow-ups › Idling — how one idle stop reads in the tab (IDLE-TEXTS-PLAN IT4, D-IT11). Pure, so the
 * words are tested without mounting the page. The words are the contract's (`IDLE_EPISODE_*_LABELS`,
 * the gate's `IDLE_TEXT_HOLDS`), never restated here.
 */

/** The decision in the contract's words: "Would text" / "Texted" / "Held" / "Idling". */
export function idleDecisionLabel(e: Pick<IdleEpisodeLine, "decision">): string {
  return IDLE_EPISODE_DECISION_LABELS[e.decision];
}

type UrgencyFacts = Pick<IdleEpisodeLine, "decision" | "holdReason" | "endedAt" | "texts">;

/**
 * The row's colour is the decision's, in the badge's own colours (2026-12-01: the office asked for whole
 * rows coloured instead of a badge per row, and the owner for "the same colours as the badges, soft and
 * see-through"). Idling — still counting toward 20 minutes — is the plain row, as its badge was grey.
 */
const DECISION_TONE: Record<IdleEpisodeDecisionValue, RowTone | null> = {
  watching: null,
  would_text: "info",
  texted: "success",
  held: "caution",
};

/**
 * The one urgent case, red over whatever the decision's colour is: the truck is still idling
 * `IDLE_CALL_AFTER_TEXT_MIN` (30) after its first text — the text did not work, the D-IT12 mark at which a
 * line to call the driver opens. In Watch it is the text that WOULD have gone, so the week's review sees
 * where a call would have been asked for. A text the carrier refused does not start the 30 minutes: the
 * driver never read it. Only a stop still going can be overdue; one that ended is history.
 */
export function idleOverdue(e: UrgencyFacts, now: number): boolean {
  if (e.endedAt) return false;
  if (e.decision !== "would_text" && e.decision !== "texted") return false;
  const first = e.texts.find((t) => t.mode !== "failed");
  return !!first && now - Date.parse(first.at) >= IDLE_CALL_AFTER_TEXT_MIN * 60_000;
}

/** The whole row's colour: red when overdue, else the decision's badge colour. */
export function idleRowTone(e: UrgencyFacts, now: number): RowTone | null {
  return idleOverdue(e, now) ? "danger" : DECISION_TONE[e.decision];
}

/** The red row's reason in words, so the colour is never the only cue (WCAG 1.4.1). */
export function idleUrgencyNote(e: UrgencyFacts, now: number): string | null {
  if (!idleOverdue(e, now)) return null;
  return e.decision === "texted" ? `Still idling ${IDLE_CALL_AFTER_TEXT_MIN}+ min after the text` : `Still idling ${IDLE_CALL_AFTER_TEXT_MIN}+ min after the text would have gone`;
}

/**
 * The sentence under the decision: why it is held, or — once a text is decided — why nothing more goes now,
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
export function idleDecisionSummary(
  episodes: readonly Pick<IdleEpisodeLine, "decision">[],
): { decision: IdleEpisodeDecisionValue; label: string; count: number; tone: RowTone | null }[] {
  return IDLE_EPISODE_DECISIONS.map((d) => ({ decision: d, label: IDLE_EPISODE_DECISION_LABELS[d], count: episodes.filter((e) => e.decision === d).length, tone: DECISION_TONE[d] })).filter(
    (s) => s.count > 0,
  );
}

/** Under the minutes: a stop still going says so, so "45 min" is not read as how long it lasted. */
export function idleRunningLabel(e: Pick<IdleEpisodeLine, "endedAt">): string | null {
  return e.endedAt ? null : "Still idling";
}
