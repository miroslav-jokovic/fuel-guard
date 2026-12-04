/**
 * One desk's tabs and words (OPERATIONS-ORCHESTRATOR-PLAN D-ORC41, Q-ORC12; ORC-C4). Pure, so the page stays
 * the page and these rules are tested once.
 *
 * Which categories a desk lists is the shared map (`deskCategories`, followUpDesks.ts) and, for the caller,
 * the API's answer (`FollowUpList.categories`); the On call tab is there exactly when the API counted the other
 * desks' urgent cases for this caller (`onCall` not null) — the desk never decides who is on call itself.
 */
import { deskCategories, FOLLOW_UP_CATEGORY_LABELS, FOLLOW_UP_ON_CALL_DESK, IDLE_STOPS_DESK, type FollowUpCategory, type FollowUpDeskSection, type FollowUpList } from "@silvicom/shared";

/**
 * `idle_stops` is the watched idle stops (IDLE-TEXTS IT4) on the desk that keeps them (`IDLE_STOPS_DESK`). Not a
 * case category: since D-ORC92 the idling CASES are on dispatch's desk, under its Idling tab, and the stops stay
 * on the shop's, under their own tab — a list of ~300 stops a day is not a queue of cases (D-IT12).
 */
export type DeskTab = FollowUpCategory | "all" | "on_call" | "idle_stops";

/** The tab the URL's `?category=` names on this desk; anything this desk does not list reads as All. */
export function deskTabOf(desk: FollowUpDeskSection, raw: string | undefined | null): DeskTab {
  const tabs: DeskTab[] = [
    "all",
    ...deskCategories(desk),
    ...(desk === IDLE_STOPS_DESK ? (["idle_stops"] as const) : []),
    ...(desk === FOLLOW_UP_ON_CALL_DESK ? (["on_call"] as const) : []),
  ];
  // A link written before D-ORC92 (`/shop/follow-ups?category=idling`) opens the stops it used to show.
  if (raw === "idling" && desk === IDLE_STOPS_DESK && !tabs.includes("idling")) return "idle_stops";
  return tabs.find((t) => t === raw) ?? "all";
}

export interface DeskTabItem {
  value: DeskTab;
  label: string;
  badge: number | undefined;
}

/**
 * All (the sum of the desk's own counts), each category the API gave this caller, and On call with the other
 * desks' urgent count when the caller is on call. Before the first answer: All alone, so nothing is offered
 * that the API may refuse.
 */
export function deskTabItems(data: Pick<FollowUpList, "desk" | "categories" | "counts" | "onCall"> | undefined): DeskTabItem[] {
  if (!data) return [{ value: "all", label: "All", badge: undefined }];
  const total = data.categories.reduce((n, c) => n + (data.counts[c] ?? 0), 0);
  return [
    { value: "all", label: "All", badge: total },
    ...data.categories.map((c) => ({ value: c, label: FOLLOW_UP_CATEGORY_LABELS[c], badge: data.counts[c] })),
    // The API answered this desk for this caller, so the caller may open it — and the stops' route is gated on
    // this same desk's screen (`IDLE_STOPS_DESK`, idle/routes). No count: the stops are not cases.
    ...(data.desk === IDLE_STOPS_DESK ? [{ value: "idle_stops" as const, label: "Idle stops", badge: undefined }] : []),
    ...(data.onCall !== null ? [{ value: "on_call" as const, label: "On call · urgent", badge: data.onCall }] : []),
  ];
}

/** The header's sentence and the empty list's, per desk. */
export const DESK_COPY: Readonly<Record<FollowUpDeskSection, { description: string; empty: string }>> = {
  maintenance: {
    description: "Samsara's warnings that keep happening on trucks and trailers, one line per problem. Call the driver, send the unit to the shop, and close it with a note. Every stop where a parked truck idled is under Idle stops.",
    empty: "Nothing to follow up. A line opens when Samsara warns about the same truck or trailer again and again.",
  },
  safety: {
    description: "Driving and compliance warnings that keep happening, one line per problem. Call the driver, coach, and close it with a note. Whoever is on call also sees every desk's urgent cases, under On call.",
    empty: "Nothing to follow up. A line opens when Samsara warns about the same driver again and again.",
  },
  dispatch: {
    description: "Trucks Samsara keeps warning are out of route, and trucks still idling after the driver was asked to shut down, one line per truck. Call the driver and close it with a note.",
    empty: "Nothing to follow up. A line opens when Samsara warns about the same truck again and again, or a truck keeps idling after its driver was asked to shut down.",
  },
};
