/**
 * How a follow-up line reads (WARNING-DESK-PLAN §4, D-WD6/D-WD15). Pure, so the words are tested once
 * and the page and the drawer cannot disagree about them.
 */
import {
  displayDayOf,
  formatDisplayDate,
  FOLLOW_UP_CATEGORY_LABELS,
  FOLLOW_UP_DRIVER_SOURCE_LABELS,
  FOLLOW_UP_STATUS_LABELS,
  followUpTimesLabel,
  matchesRecordSearch,
  type FollowUpAction,
  type FollowUpLine,
  type FollowUpSeverity,
} from "@silvicom/shared";
import type { SortState } from "@silvicom/ui";
import type { BadgeTone } from "@/lib/badges";

export interface StateBadge {
  tone: BadgeTone;
  text: string;
}

/**
 * The State column. The derived states outrank the status because each asks for an act: an automatic check that
 * cannot text the driver asks for a call (`needs_call`, ORC-C5b — D-ORC56: "nothing but a desk problem", which
 * D-ORC92 puts on dispatch's desk); a warning after the call means the call did not fix it; "looks fixed" asks a
 * person to confirm and close.
 */
export function stateBadge(line: Pick<FollowUpLine, "status" | "outcome" | "warnedAgain" | "looksFixed"> & Partial<Pick<FollowUpLine, "colourReason">>): StateBadge {
  if (line.status === "closed") return { tone: "neutral", text: line.outcome === "not_a_problem" ? "Closed — not a problem" : "Closed — fixed" };
  if (line.colourReason === "needs_call") return { tone: "danger", text: "Needs a call — can't text" };
  if (line.warnedAgain) return { tone: "danger", text: "Warned again after the call" };
  if (line.looksFixed) return { tone: "success", text: "Looks fixed — confirm" };
  if (line.status === "new") return { tone: "info", text: FOLLOW_UP_STATUS_LABELS.new };
  return { tone: "neutral", text: FOLLOW_UP_STATUS_LABELS[line.status] };
}

export const SEVERITY_BADGE: Record<FollowUpSeverity, StateBadge | null> = {
  urgent: { tone: "danger", text: "Urgent" },
  high: { tone: "caution", text: "High" },
  normal: null,
};

/** "Trailer tire losing air (ATIS lamp) · 5 times in 3 days". */
export function problemDetail(line: Pick<FollowUpLine, "warningCount" | "firstAt" | "lastAt">): string {
  return followUpTimesLabel(line.warningCount, line.firstAt, line.lastAt);
}

/** "Trailer R535973 · truck 847", "Truck 847", "Bill · Example Truck Repair #A-100", or the Samsara name with "not in roster". */
export function unitLabel(line: Pick<FollowUpLine, "subjectKind" | "subjectName" | "truck" | "trailer" | "inRoster">): string {
  if (line.subjectKind === "driver") return line.truck ? `Truck ${line.truck.number}` : "";
  // A shop's bill the repair-bills worker could not place on a truck or trailer (0747, D-RW49): "Bill · <shop #inv>".
  if (line.subjectKind === "repair_bill") return line.subjectName ? `Bill · ${line.subjectName}` : "Bill";
  const parts: string[] = [];
  if (line.trailer) parts.push(`Trailer ${line.trailer.number}`);
  if (line.truck) parts.push(`${line.trailer ? "truck" : "Truck"} ${line.truck.number}`);
  if (parts.length === 0) parts.push(line.subjectName ?? (line.subjectKind === "trailer" ? "Trailer" : "Truck"));
  const label = parts.join(" · ");
  return line.inRoster ? label : `${label} (not in roster)`;
}

/** "Angel Perez (trailer pairing)" — which record named the driver, so a guess never reads as a fact. */
export function driverLabel(line: Pick<FollowUpLine, "driver" | "subjectKind" | "inRoster">): string | null {
  if (!line.driver) return null;
  const notInRoster = line.driver.id === null ? ", not in roster" : "";
  return `${line.driver.name} (${FOLLOW_UP_DRIVER_SOURCE_LABELS[line.driver.source]}${notInRoster})`;
}

/** "2 h ago", "3 days ago" — the Last time column. */
export function agoLabel(iso: string, nowMs: number): string {
  const minutes = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/**
 * Search across the words a person types — unit, driver, problem, category, the driver's phone — by the
 * shared search rule, `matchesRecordSearch` (small-screen page audit 2026-11-28), so "mike 1201" finds
 * Mike on truck 1201 and "676" never finds truck 1676.
 */
export function matchesFollowUpSearch(line: FollowUpLine, needle: string): boolean {
  return matchesRecordSearch(needle, {
    names: [line.ruleLabel, line.subjectName, line.driver?.name, FOLLOW_UP_CATEGORY_LABELS[line.category]],
    units: [line.truck?.number, line.trailer?.number],
    phones: [line.driver?.phone],
  });
}

/** Samsara's coaching state in words (D-WD8: shown as Samsara holds it, never changed from here). */
const COACHING: Record<string, string> = {
  needsReview: "needs review",
  needsCoaching: "needs coaching",
  coached: "coached",
  reviewed: "reviewed",
  dismissed: "dismissed",
  needsRecognition: "needs recognition",
  recognized: "recognized",
};
export function coachingLabel(state: string): string {
  return COACHING[state] ?? state;
}

function hoursText(h: number): string {
  return h % 24 === 0 ? `${h / 24} ${h === 24 ? "day" : "days"}` : `${h} hours`;
}

/** What a rule's numbers mean, in one sentence: "3 times in 7 days", "The first time", "Not cleared after 3 days". */
export function ruleCountText(r: { thresholdCount: number; windowDays: number; minActiveHours: number }): string {
  if (r.minActiveHours > 0 && r.thresholdCount === 1) return `Not cleared after ${hoursText(r.minActiveHours)}`;
  const base = r.thresholdCount === 1 ? "The first time" : `${r.thresholdCount} times in ${r.windowDays} ${r.windowDays === 1 ? "day" : "days"}`;
  return r.minActiveHours > 0 ? `${base}, each on ${hoursText(r.minActiveHours)}` : base;
}

// ── the list's order (D-WD18; design contract §5.3) ─────────────────────────────────────────────
/**
 * The order the list OPENS in, until a header is clicked: open lines by their newest warning, closed ones
 * by their close — each the row's own event time, newest first, as every list of records does. The key
 * `closedAt` is not a column; a header click writes its own key to the URL and this steps aside.
 */
export function followUpListSort(url: SortState, closed: boolean): SortState {
  if (url.key) return url;
  return closed ? { key: "closedAt", dir: "desc" } : { key: "lastAt", dir: "desc" };
}

/** What each sortable column sorts by — the words the cell prints, or the instant behind "2 h ago". */
export function followUpSortValue(line: FollowUpLine, key: string): unknown {
  if (key === "problem") return line.ruleLabel;
  if (key === "unit") return unitLabel(line) || line.subjectName;
  if (key === "lastAt") return Date.parse(line.lastAt);
  if (key === "closedAt") return line.closedAt ? Date.parse(line.closedAt) : null;
  return null;
}

export interface WarningDay<T> {
  /** `YYYY-MM-DD` on the reader's clock — the group's key. */
  day: string;
  /** `MM/DD/YYYY`, the heading. */
  label: string;
  warnings: T[];
}

/**
 * The drawer's warnings, one group per calendar day on the reader's clock, in the order given (the API
 * sends them newest first). A line can carry 70 warnings over a week; a day heading lets the eye find
 * "today" without reading every date.
 */
export function warningsByDay<T extends { happenedAt: string }>(warnings: readonly T[]): WarningDay<T>[] {
  const out: WarningDay<T>[] = [];
  for (const w of warnings) {
    const day = displayDayOf(new Date(w.happenedAt));
    const last = out[out.length - 1];
    if (last && last.day === day) last.warnings.push(w);
    else out.push({ day, label: formatDisplayDate(new Date(w.happenedAt)), warnings: [w] });
  }
  return out;
}

/**
 * The act a line's form opens on — its NEXT step (WARNING-DESK-V2-PLAN D-WD33, §6a). The person can
 * still choose anything; this only makes the usual act one tap on Save (R7: a set-apart key action is
 * found up to 4× faster). Read in the order the state badge reads, because the badge says why:
 * - warned again after the call → call again: the call did not fix it;
 * - looks fixed → close it as fixed: the quiet day is what the line was waiting for;
 * - called, or at the shop → close as fixed: the work is done or under way;
 * - new → call the driver.
 * A closed line has no next step and no form.
 */
export function nextStep(line: Pick<FollowUpLine, "status" | "warnedAgain" | "looksFixed">): FollowUpAction | null {
  if (line.status === "closed") return null;
  if (line.warnedAgain) return "called";
  if (line.looksFixed) return "closed_fixed";
  if (line.status === "called" || line.status === "sent_to_shop") return "closed_fixed";
  return "called";
}

