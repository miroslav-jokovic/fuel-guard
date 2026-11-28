import {
  availableNear,
  homeTimeChipUrgent,
  isUnassignedPool,
  legalDriveMs,
  matchesRecordSearch,
  needsAttention,
  warningIsUrgent,
  type DispatchBoardRow,
  type DispatchScope,
  type BoardWarning,
  type SavedViewTable,
} from "@silvicom/shared";
import { type DataTableColumn } from "@silvicom/ui";
import { formatDate } from "@/lib/format";
import { POOL_OPTION, admitsScope, type ScopeFilter } from "./dispatchScope";

export { NO_FLEET_OPTION, POOL_FLEET, POOL_OPTION, dispatcherLabel } from "./dispatchScope";

/**
 * How the dispatch board page narrows and words its rows (DISPATCH-BOARD-PLAN §5). Every VERDICT on a
 * row is the server's (`@silvicom/shared` `dispatchBoard.ts`); this file only decides which rows to
 * show and how to say a number, so it can be tested without rendering a table.
 */

/**
 * The queues — each a predicate over the server's flags, defined once (plan §4 #5).
 *
 * The board SHOWS two of them as tabs (`BOARD_TABS`): the dispatchers found seven tabs confusing
 * (2026-10-15, DISPATCH-BOARD-V2-PLAN D-DBV2), and the owner retired the third, "Needs a load", on
 * 2026-10-20 (DISPATCH-LOADS-COUNTS-PLAN §1, §11): it was Empty now ∪ No next load, and "no next load"
 * is true of nearly every truck mid-haul, so it said 196 of 205 trucks. The Next load column already
 * answers the question, row by row. The narrow queues stay because the Operations cards count by them
 * and open the board on them (FLEET-MANAGER-HOME-PLAN D-FM7: the number on the card is the rows
 * behind its door) — a narrow queue a link opens is shown as a tab of its own while it is in force.
 */
export const BOARD_QUEUES = [
  { value: "all", label: "All trucks", test: () => true },
  { value: "attention", label: "Needs attention", test: (r: DispatchBoardRow) => needsAttention(r.flags) },
  { value: "late", label: "Late risk", test: (r: DispatchBoardRow) => r.flags.lateRisk },
  { value: "no-next", label: "No next load", test: (r: DispatchBoardRow) => r.flags.noNextLoad },
  { value: "empty", label: "Empty now", test: (r: DispatchBoardRow) => r.flags.emptyNow },
  { value: "hos-low", label: "HOS low", test: (r: DispatchBoardRow) => r.flags.hosLow },
  { value: "no-gps", label: "No GPS", test: (r: DispatchBoardRow) => r.flags.noGps },
] as const;
export type BoardQueue = (typeof BOARD_QUEUES)[number]["value"];
export const BOARD_TABS: readonly BoardQueue[] = ["all", "attention"];

/**
 * "Which trucks will be free in Florida, near Orlando, within a day?" (D-DBV3) — the dispatchers' own
 * board's `fl` box, made precise. `near` is a point already resolved from a city the board knows
 * (`knownCityPoints`); `withinHours` is a horizon from now, not a date, so a saved view of "free within
 * 24 h" means the same thing tomorrow.
 */
export interface AvailableFilter {
  states: string[];
  near: { lat: number; lng: number; radiusMiles: number } | null;
  withinHours: number | null;
}
export const NO_AVAILABLE_FILTER: AvailableFilter = { states: [], near: null, withinHours: null };

export interface BoardFilter extends ScopeFilter {
  queue: BoardQueue;
  search: string;
  available?: AvailableFilter;
}

/** The rows a filter admits, in the order given. `now` sets the "within N hours" horizon. */
export function filterBoard(
  rows: readonly DispatchBoardRow[],
  scope: DispatchScope,
  f: BoardFilter,
  now: Date = new Date(),
): DispatchBoardRow[] {
  const queue = BOARD_QUEUES.find((q) => q.value === f.queue) ?? BOARD_QUEUES[0];
  const a = f.available ?? NO_AVAILABLE_FILTER;
  const by = a.withinHours != null ? new Date(now.getTime() + a.withinHours * 3_600_000).toISOString() : null;
  return rows.filter((r) => {
    if (!admitsScope(r, scope, f)) return false;
    // "All" still leaves the parked pool out unless it is asked for by name. A board rule, not a scope
    // rule: a truck parked in the shop is not work, but a load on the Loads page is a record and stays.
    if (!f.mine && !f.fleet && isUnassignedPool(r.fleetCode)) return false;
    if (!queue.test(r)) return false;
    // A truck in the shop is not available anywhere, whatever its last position says.
    if ((a.states.length || a.near || by) && (r.inShop || !availableNear(r.available, { states: a.states, near: a.near, by }))) return false;
    return matchesRecordSearch(f.search, {
      names: [
        r.fleetCode, r.driver?.name, r.coDriver?.name, r.current?.customerName, r.position?.place, r.current?.nextStop?.city,
        r.available?.city, r.available?.state,
      ],
      units: [r.unitNumber, r.current?.trailerUnit],
      ids: [r.current?.ref, r.next?.ref, r.available?.postalCode],
    });
  });
}

/**
 * The rows every filter but the Dispatcher choice admits — what that choice's counts are of (Q-DBV9).
 * The parked pool is asked for by name (`filterBoard`), so it is read apart and added: the two halves
 * cannot overlap.
 */
export function rowsBeforeScope(rows: readonly DispatchBoardRow[], scope: DispatchScope, f: BoardFilter, now: Date = new Date()): DispatchBoardRow[] {
  const open = { ...f, mine: false };
  return [...filterBoard(rows, scope, { ...open, fleet: "" }, now), ...filterBoard(rows, scope, { ...open, fleet: POOL_OPTION }, now)];
}

/**
 * Trucks free in each state, over the rows every filter but State admits (Q-DBV9). The owner chose AL
 * (8) on 2026-10-16 and got an empty table: the count had been taken over every row the board
 * returned — other fleets, the pool, trucks in the shop — while the table showed one fleet. Now the
 * number beside a state is the rows choosing it adds, and a truck in the shop, which no state filter
 * admits, is not counted in any.
 */
export function stateCounts(rows: readonly DispatchBoardRow[], scope: DispatchScope, f: BoardFilter, now: Date = new Date()): Map<string, number> {
  const a = f.available ?? NO_AVAILABLE_FILTER;
  const out = new Map<string, number>();
  for (const r of filterBoard(rows, scope, { ...f, available: { ...a, states: [] } }, now)) {
    const st = r.inShop ? null : r.available?.state?.toUpperCase();
    if (st) out.set(st, (out.get(st) ?? 0) + 1);
  }
  return out;
}

/**
 * Trucks per dispatcher, in numbers (the owner, 2026-10-15: "we have that but it is not transparent in
 * numbers"). One count per fleet code, and of those how many are empty now — the figure a dispatcher
 * plans the morning from. Counted from the board's own rows, so the census and the table cannot disagree.
 */
export function fleetCensus(rows: readonly DispatchBoardRow[]): Map<string | null, { trucks: number; empty: number }> {
  const out = new Map<string | null, { trucks: number; empty: number }>();
  for (const r of rows) {
    const c = out.get(r.fleetCode) ?? { trucks: 0, empty: 0 };
    c.trucks += 1;
    if (r.flags.emptyNow) c.empty += 1;
    out.set(r.fleetCode, c);
  }
  return out;
}

/**
 * Available's colour, the dispatchers' habit carried over (Q-DBV5): red when the truck is free now or
 * already should have been — it needs a load — amber within a day, green later. In the shop, or no
 * time at all, is no colour: there is nothing to plan.
 *
 * A truck at home with its driver (`basis: "home_time"`, HOME-TIME-PLAN D-HT10) is quiet until his
 * return passes and red after it: before, it is planned and nobody's problem; after, it should be
 * rolling. Never amber or green — "free on Thursday" for a truck at a house is a promise, not a plan.
 */
export const AVAILABLE_SOON_MS = 24 * 3_600_000;
export function availableTone(r: DispatchBoardRow, now: Date): "danger" | "warning" | "success" | "neutral" {
  if (r.inShop || !r.available?.at) return "neutral";
  const ms = Date.parse(r.available.at) - now.getTime();
  if (r.available.basis === "home_time") return ms <= 0 ? "danger" : "neutral";
  if (ms <= 0) return "danger";
  return ms <= AVAILABLE_SOON_MS ? "warning" : "success";
}

/**
 * The columns, in the order the dispatchers' own board reads (DISPATCH-BOARD-V2-PLAN D-DBV1): who, whose,
 * when and where it is free, how far it still has to drive, and its state. Seven facts a row where there
 * were eighteen; what left the row went to the drawer, one click away.
 *
 * Widths are budgeted to fit the table's 1104 px at a 1440 px screen with the sidebar open (measured
 * 2026-10-10, when a first cut at 1664 px hid the columns the board exists for): the defaults, Warnings
 * (DBV3) included, sum to 976 px. Cells wrap rather than widen.
 *
 * The LIVE columns — HOS, Now, Current load, Next stop, Next load — are the old board's, and stay one
 * tick away in the column picker for whoever runs the dense board (`BOARD_LIVE_COLUMNS`, hidden by
 * default). Every column sorts, by the quantity its words describe (`boardSortValue`).
 */
// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28).
export const BOARD_COLUMNS: DataTableColumn[] = [
  { key: "unit", label: "Truck", width: "sm", sortable: true, cellClass: "font-medium text-ink", card: "title" },
  { key: "driver", label: "Driver", width: "md", sortable: true, card: "sentence" },
  { key: "dispatcher", label: "Dispatcher", width: "sm", sortable: true, card: "figure" },
  { key: "available", label: "Available", width: "md", sortable: true, card: "meta" },
  { key: "availableIn", label: "Available in", width: "lg", sortable: true, card: "sentence" },
  { key: "milesLeft", label: "Miles left", width: "sm", sortable: true, numeric: true, card: "figure" },
  { key: "status", label: "Status", width: "md", sortable: true, card: "status" },
  { key: "warnings", label: "Warnings", width: "md", sortable: true, card: "detail" },
  { key: "hos", label: "HOS", width: "sm", sortable: true, card: "detail" },
  { key: "now", label: "Now", width: "md", sortable: true, card: "detail" },
  { key: "load", label: "Current load", width: "md", sortable: true, card: "detail" },
  { key: "nextStop", label: "Next stop", width: "md", sortable: true, card: "detail" },
  { key: "next", label: "Next load", width: "sm", sortable: true, card: "detail" },
];
export const BOARD_LIVE_COLUMNS = ["hos", "now", "load", "nextStop", "next"] as const;

/**
 * What the current load pays (LOAD-RATES-PLAN D-RATE8), after Miles left: the two figures a dispatcher
 * weighs a truck's run by. Only for a reader holding `dispatch.load_rates` (`withRateColumn`) — for anyone
 * else it does not exist, so the picker does not list it, and the API sends them no `charges` (D-RATE7).
 * HIDDEN by default, one click away in Columns (`BOARD_DEFAULT_HIDDEN`) — owner, 2026-11-20, Q-RATE1 (c):
 * at 1440 px every visible option pushed Notes off the board, and the price is in the truck drawer.
 * `sm` because a figure up to "$11,000.00" fits, and its split note wraps.
 */
export const BOARD_RATE_COLUMN: DataTableColumn = { key: "rate", label: "Rate", width: "sm", sortable: true, numeric: true, card: "figure" };
/** What a reader who never chose columns starts without: the Live columns (D-DBV1) and Rate (Q-RATE1). */
export const BOARD_DEFAULT_HIDDEN = [...BOARD_LIVE_COLUMNS, BOARD_RATE_COLUMN.key];
export function withRateColumn(columns: DataTableColumn[], seesRates: boolean): DataTableColumn[] {
  if (!seesRates) return columns;
  const at = columns.findIndex((c) => c.key === "milesLeft") + 1;
  return [...columns.slice(0, at), BOARD_RATE_COLUMN, ...columns.slice(at)];
}

/**
 * The board's table id, from the one place it is spelled (`SAVED_VIEW_TABLES`): the column picker's
 * storage key (`fg.cols.dispatch.board`) and the saved views' `table_id` (admitted by migration 0452),
 * so the two agree about what "the board" is called by construction.
 */
export const BOARD_TABLE: SavedViewTable = "dispatch.board";
/**
 * The column picker's storage id, versioned apart from the views' table id: a reader who set columns on
 * the v1 board stored a hidden-list for nine columns, and reading it here would show them every Live
 * column again. Saved views keep `BOARD_TABLE`, the id migration 0452 admitted.
 */
export const BOARD_COLUMNS_ID = `${BOARD_TABLE}.v2`;

/** The column keys a `?sort=` link may name — derived, so a new sortable column cannot be forgotten. */
export const BOARD_SORT_KEYS = [...BOARD_COLUMNS, BOARD_RATE_COLUMN].filter((c) => c.sortable).map((c) => c.key);
/** The board opens soonest-free first, as the dispatchers' own board does. */
export const BOARD_DEFAULT_SORT = "available";

/**
 * What each board column sorts by (`sortRows` accessor). A cell shows words; it sorts by the quantity
 * the words describe — drive time left, the stop's appointment, when the truck empties — so "2h 05m"
 * sorts below "10h 00m" and "Thu 10/09" before "Fri 10/10".
 *
 * Status sorts by what needs a dispatcher first: empty, then late, at risk, on time, no verdict, and the
 * shop last, because the reason to sort that column is to bring the trucks that need a load or will miss
 * an appointment to the top. A truck at home with its driver sorts just before the shop: like it, it
 * cannot take a load, and unlike "empty" it does not need one.
 */
const ON_TIME_RANK: Record<string, number> = { late: 0, at_risk: 1, on_time: 2 };
export function boardSortValue(r: DispatchBoardRow, key: string): unknown {
  switch (key) {
    case "unit":
      return r.unitNumber;
    case "driver":
      return r.driver?.name ?? r.current?.driverName ?? null;
    case "dispatcher":
      return r.fleetCode;
    case "available":
      return r.inShop ? null : (r.available?.at ?? null);
    case "availableIn":
      return r.available ? [r.available.state, r.available.city].filter(Boolean).join(" ") || null : null;
    case "milesLeft":
      return milesLeftOf(r);
    case "warnings":
      // Most pressing first: an urgent item (overdue, or a random test) counts three times a due one, and
      // an open note mention (UNIT-NOTES-PLAN D-UN18) as much as a due one. A home-time chip weighs the
      // same way: overdue or a truck past its limit as urgent, the rest as due.
      return r.warnings.length || r.noteMentions.length || hasHomeTimeChips(r)
        ? (r.warnings.reduce((n, w) => n + (warningIsUrgent(w) ? 3 : 1), 0) + r.noteMentions.length + homeTimeChipsOf(r).reduce((n, c) => n + (homeTimeChipUrgent(c) ? 3 : 1), 0)) * -1
        : null;
    case "status":
      return r.inShop ? 4 : r.available?.basis === "home_time" ? 3.8 : !r.current ? 0 : (ON_TIME_RANK[r.onTime] ?? 3) + 0.5;
    case "hos":
      return legalDriveLeft(r);
    case "now":
      return r.position?.place ?? null;
    case "load":
      return r.current?.ref ?? null;
    case "nextStop":
      return r.current?.nextStop?.appointmentEnd ?? r.current?.nextStop?.appointmentStart ?? null;
    case "next":
      return r.next?.ref ?? null;
    case "rate":
      return r.current?.charges?.total_charge ?? null;
    default:
      return null;
  }
}

/** "5h 12m", "45m", or "—". */
export function durationWords(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const mins = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

/** The binding clock, the one that ends the driver's day first — the number a dispatcher plans with. */
export function legalDriveLeft(r: DispatchBoardRow): number | null {
  return r.hos ? legalDriveMs({ ...r.hos, timeUntilBreakMs: r.hos.breakRemainingMs }) : null;
}

/** How old the GPS fix is, in the words the board uses: "now", "4 min", "3 h", "2 d". */
export function gpsAgeWords(seconds: number | null | undefined): string {
  if (seconds == null) return "no fix";
  if (seconds < 90) return "now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172_800) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86_400)} d`;
}

/** "Lakeland, FL 33801" — where the truck is next free, ZIP included as the dispatchers' board shows it. */
export function availablePlace(r: DispatchBoardRow): string {
  const a = r.available;
  if (!a) return "";
  const region = [a.state, a.postalCode].filter(Boolean).join(" ");
  return [a.city, region].filter(Boolean).join(", ") || a.place || "";
}

/**
 * One warning in the dispatchers' words (D-DBV5, DBV4): "Random test: send to collection", "Med card
 * expired 10/01/2026", "CDL expires 11/02/2026", "Annual overdue 09/30/2026", "6-month due 11/01/2026",
 * "Oil in 1,133 mi", "Oil 5,062 mi over", "Repair order open" — the trailer's prefixed "Trailer".
 */
const KIND_WORDS: Record<BoardWarning["kind"], string> = {
  random_test: "Random test", medical_card: "Med card", cdl: "CDL", annual: "Annual", six_month: "6-month", oil: "Oil", repair_order: "Repair order",
};
export function warningWords(w: BoardWarning): string {
  // The redacted fact, and nothing else: no date, no pool, no result (Q-DBV3).
  if (w.kind === "random_test") return "Random test: send to collection";
  // A licence or a card expires; a dated inspection falls due.
  if (w.kind === "medical_card" || w.kind === "cdl") {
    return `${KIND_WORDS[w.kind]} ${w.verdict === "overdue" ? "expired" : "expires"}${w.dueOn ? ` ${formatDate(w.dueOn)}` : ""}`;
  }
  const what = `${w.unit === "trailer" ? "Trailer " : ""}${w.unit === "trailer" ? KIND_WORDS[w.kind].toLowerCase() : KIND_WORDS[w.kind]}`;
  if (w.kind === "repair_order") return `${what} open`;
  if (w.milesLeft != null) {
    const mi = Math.abs(w.milesLeft).toLocaleString("en-US");
    return w.verdict === "overdue" ? `${what} ${mi} mi over` : `${what} in ${mi} mi`;
  }
  return `${what} ${w.verdict}${w.dueOn ? ` ${formatDate(w.dueOn)}` : ""}`;
}

/**
 * The row's miles left. An empty truck has none to drive, so it reads 0 rather than a dash: the board
 * opens soonest-free first, and on 2026-10-16 its whole first page was empty trucks, so the column
 * looked broken (owner: "Miles left column is empty"). A truck in the shop, or a load the estimate could
 * not measure, has no figure.
 */
export function milesLeftOf(r: DispatchBoardRow): number | null {
  if (r.inShop) return null;
  return r.current ? r.milesLeft : 0;
}

/** "≈ 412 mi" — the v1 estimate says it is one (Q-DBV4); an empty truck's 0 is exact, not estimated. */
export function milesLeftWords(miles: number | null): string {
  if (miles == null) return "—";
  return miles === 0 ? "0 mi" : `≈ ${miles.toLocaleString("en-US")} mi`;
}

/** "Indianapolis, IN" from a stop's parts, or the place name when the city is missing. */
export function stopPlace(s: { city: string | null; state: string | null; name: string | null } | null | undefined): string {
  if (!s) return "";
  return [s.city, s.state].filter(Boolean).join(", ") || s.name || "";
}


/** A Loads-page stop as the board names it: McLeod's real location name first, then the stop's own name. */
export function loadStopName(s: { location_name?: string | null; name: string | null } | null | undefined): string {
  return s ? s.location_name || s.name || "" : "";
}

/**
 * Every home-time chip on the row, across its seats (HOME-TIME-PLAN D-HT11). `?? []` on purpose: a web
 * bundle newer than the API it reaches gets rows without the list for the minutes of a deploy.
 */
export const homeTimeChipsOf = (r: DispatchBoardRow) => (r.homeTimes ?? []).flatMap((h) => h.chips);
export const hasHomeTimeChips = (r: DispatchBoardRow): boolean => homeTimeChipsOf(r).length > 0;
