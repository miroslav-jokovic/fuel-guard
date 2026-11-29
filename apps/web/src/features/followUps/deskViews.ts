/**
 * How the desk is read (WARNING-DESK-V2-PLAN C2): its five views, Today's three groups, the By driver
 * grouping, and the times "call back" and "snooze" mean. Pure — the page, the decision and the tests
 * read one definition.
 */
import { wallClockInZone, wallClockToUtc, type FollowUpLine } from "@silvicom/shared";

// ── views (D-WD27) ────────────────────────────────────────────────────────────────────────────────
/** `?view=` — Today is the default and stays out of the URL. */
export const DESK_VIEWS = ["today", "all", "driver", "snoozed", "closed"] as const;
export type DeskView = (typeof DESK_VIEWS)[number];
export const DESK_VIEW_LABELS: Record<DeskView, string> = {
  today: "Today",
  all: "All open",
  driver: "By driver",
  snoozed: "Snoozed",
  closed: "Closed",
};

// ── Today's groups (D-WD27) ───────────────────────────────────────────────────────────────────────
export const TODAY_GROUPS = ["call", "callback", "confirm"] as const;
export type TodayGroup = (typeof TODAY_GROUPS)[number];
export const TODAY_GROUP_LABELS: Record<TodayGroup, string> = {
  call: "Needs a call",
  callback: "Call back",
  confirm: "Confirm & close",
};

type Groupable = Pick<FollowUpLine, "status" | "snoozed" | "severity" | "warnedAgain" | "callBackDue" | "looksFixed" | "dueAt">;

/**
 * Which of Today's groups a line is in, or null when it is not Today's.
 * - Warned again after the call → **Needs a call**: the call did not fix it.
 * - A call-back that is due → **Call back**; one that is not due yet waits, and is in no group.
 * - Urgent or high and nobody has called → **Needs a call**.
 * - Looks fixed → **Confirm & close**.
 * A snoozed or closed line is never Today's; the rest of the open lines live under All open.
 */
export function todayGroup(l: Groupable): TodayGroup | null {
  if (l.status === "closed" || l.snoozed) return null;
  if (l.warnedAgain) return "call";
  if (l.callBackDue) return "callback";
  if (l.dueAt) return null;
  if ((l.severity === "urgent" || l.severity === "high") && l.status === "new") return "call";
  if (l.looksFixed) return "confirm";
  return null;
}

const GROUP_RANK: Record<TodayGroup, number> = { call: 0, callback: 1, confirm: 2 };

/**
 * The lines a view shows, in its order. Today: by group, then newest activity first within a group (D-WD18).
 * Every other view keeps the caller's order (the URL's sort).
 */
export function linesOfView<L extends Groupable & Pick<FollowUpLine, "lastAt">>(lines: readonly L[], view: DeskView): L[] {
  switch (view) {
    case "today":
      return lines
        .filter((l) => todayGroup(l) !== null)
        .sort((a, b) => GROUP_RANK[todayGroup(a)!] - GROUP_RANK[todayGroup(b)!] || Date.parse(b.lastAt) - Date.parse(a.lastAt));
    case "all":
    case "driver":
      return lines.filter((l) => l.status !== "closed" && !l.snoozed);
    case "snoozed":
      return lines.filter((l) => l.status !== "closed" && l.snoozed);
    case "closed":
      return [...lines];
  }
}

export interface GroupSummary {
  group: TodayGroup;
  count: number;
  /** When the longest-waiting line in the group was last touched (or became due) — "oldest 2 d". */
  oldestSince: string | null;
}

/** Each of Today's groups with its count and the age of its oldest untouched line (D-WD27). */
export function todaySummary(lines: readonly (Groupable & Pick<FollowUpLine, "firstAt" | "contactedAt">)[]): GroupSummary[] {
  return TODAY_GROUPS.map((group) => {
    const inGroup = lines.filter((l) => todayGroup(l) === group);
    const since = inGroup.map((l) => (group === "callback" ? l.dueAt : l.contactedAt) ?? l.firstAt).filter((v): v is string => !!v);
    const oldest = since.length ? since.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b)) : null;
    return { group, count: inGroup.length, oldestSince: oldest };
  });
}

// ── By driver (D-WD26) ────────────────────────────────────────────────────────────────────────────
export interface PersonGroup<L> {
  key: string;
  name: string;
  phone: string | null;
  lines: L[];
}

/**
 * Open lines grouped by the person one call reaches (`personKey`, B2): a driver with three problems is
 * one call. Most lines first, then the newest activity. Lines with nobody on the unit are not a call and
 * are left out (the page says how many).
 */
export function linesByPerson<L extends Pick<FollowUpLine, "personKey" | "driver" | "subjectName" | "lastAt">>(lines: readonly L[]): PersonGroup<L>[] {
  const groups = new Map<string, PersonGroup<L>>();
  for (const l of lines) {
    if (!l.personKey) continue;
    const g = groups.get(l.personKey) ?? { key: l.personKey, name: l.driver?.name ?? l.subjectName ?? "Unknown driver", phone: l.driver?.phone ?? null, lines: [] };
    if (!g.phone && l.driver?.phone) g.phone = l.driver.phone;
    g.lines.push(l);
    groups.set(l.personKey, g);
  }
  const newest = (g: PersonGroup<L>) => Math.max(...g.lines.map((l) => Date.parse(l.lastAt)));
  return [...groups.values()].sort((a, b) => b.lines.length - a.lines.length || newest(b) - newest(a));
}

// ── times (D-WD23, D-WD25) ────────────────────────────────────────────────────────────────────────
const HOUR = 3_600_000;

/** `days` days after today, at 8:00 on the carrier's clock — "tomorrow morning", not "in 24 hours". */
function morningIn(days: number, nowMs: number, zone: string): string {
  const today = wallClockInZone(new Date(nowMs), zone);
  const day = new Date(Date.UTC(today.year, today.month - 1, today.day + days));
  return new Date(
    wallClockToUtc({ year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: 8, minute: 0, second: 0 }, zone),
  ).toISOString();
}

/** "No answer": when to call back. `pick` is the person's own time, asked in its own field. */
export const CALL_BACK_OPTIONS = [
  { value: "1h", label: "In 1 hour" },
  { value: "3h", label: "In 3 hours" },
  { value: "tomorrow", label: "Tomorrow 8:00 AM" },
  { value: "pick", label: "Pick a time" },
] as const;
export type CallBackOption = (typeof CALL_BACK_OPTIONS)[number]["value"];

export function callBackAt(option: Exclude<CallBackOption, "pick">, nowMs: number, zone: string): string {
  if (option === "1h") return new Date(nowMs + HOUR).toISOString();
  if (option === "3h") return new Date(nowMs + 3 * HOUR).toISOString();
  return morningIn(1, nowMs, zone);
}

/** Snooze until — at most 30 days (FOLLOW_UP_SNOOZE_MAX_DAYS, 0665's CHECK); each ends at 8:00 that morning. */
export const SNOOZE_FOR = [
  { value: "1", label: "Until tomorrow" },
  { value: "3", label: "For 3 days" },
  { value: "7", label: "For a week" },
  { value: "14", label: "For 2 weeks" },
  { value: "29", label: "For 4 weeks" },
] as const;
export type SnoozeFor = (typeof SNOOZE_FOR)[number]["value"];

export function snoozeUntil(days: SnoozeFor, nowMs: number, zone: string): string {
  return morningIn(Number(days), nowMs, zone);
}
