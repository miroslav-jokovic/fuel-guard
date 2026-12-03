/**
 * One desk's tabs and words (OPERATIONS-ORCHESTRATOR-PLAN D-ORC41, Q-ORC12; ORC-C4). Pure, so the page stays
 * the page and these rules are tested once.
 *
 * Which categories a desk lists is the shared map (`deskCategories`, followUpDesks.ts) and, for the caller,
 * the API's answer (`FollowUpList.categories`); the On call tab is there exactly when the API counted the other
 * desks' urgent cases for this caller (`onCall` not null) — the desk never decides who is on call itself.
 */
import { deskCategories, FOLLOW_UP_CATEGORY_LABELS, FOLLOW_UP_ON_CALL_DESK, type FollowUpCategory, type FollowUpDeskSection, type FollowUpList } from "@silvicom/shared";

export type DeskTab = FollowUpCategory | "all" | "on_call";

/** The tab the URL's `?category=` names on this desk; anything this desk does not list reads as All. */
export function deskTabOf(desk: FollowUpDeskSection, raw: string | undefined | null): DeskTab {
  const tabs: DeskTab[] = ["all", ...deskCategories(desk), ...(desk === FOLLOW_UP_ON_CALL_DESK ? (["on_call"] as const) : [])];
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
export function deskTabItems(data: Pick<FollowUpList, "categories" | "counts" | "onCall"> | undefined): DeskTabItem[] {
  if (!data) return [{ value: "all", label: "All", badge: undefined }];
  const total = data.categories.reduce((n, c) => n + (data.counts[c] ?? 0), 0);
  return [
    { value: "all", label: "All", badge: total },
    ...data.categories.map((c) => ({ value: c, label: FOLLOW_UP_CATEGORY_LABELS[c], badge: data.counts[c] })),
    ...(data.onCall !== null ? [{ value: "on_call" as const, label: "On call · urgent", badge: data.onCall }] : []),
  ];
}

/** The header's sentence and the empty list's, per desk. */
export const DESK_COPY: Readonly<Record<FollowUpDeskSection, { description: string; empty: string }>> = {
  maintenance: {
    description: "Samsara's warnings that keep happening on trucks and trailers, and the idling check's cases, one line per problem. Call the driver, send the unit to the shop, and close it with a note.",
    empty: "Nothing to follow up. A line opens when Samsara warns about the same truck or trailer again and again.",
  },
  safety: {
    description: "Driving and compliance warnings that keep happening, one line per problem. Call the driver, coach, and close it with a note. Whoever is on call also sees every desk's urgent cases, under On call.",
    empty: "Nothing to follow up. A line opens when Samsara warns about the same driver again and again.",
  },
  dispatch: {
    description: "Trucks Samsara keeps warning are out of route, one line per truck. Call the driver and close it with a note.",
    empty: "No truck is repeatedly out of route. A follow-up opens when Samsara warns about the same truck again and again.",
  },
};
