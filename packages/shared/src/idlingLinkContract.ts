/**
 * The Idling page's URL (`/idling`), ONE definition read by the page and by Ask AI's `idle_report`
 * link (F21 R4b, D-AI6). See `fuelCostsLinkContract.ts` for why a query string gets a contract.
 *
 * The page keeps its window as two calendar days, `from=YYYY-MM-DD&to=YYYY-MM-DD`, both inclusive,
 * on the carrier's calendar: `useIdleBreakdown` reads `from`/`to` as days, the same days
 * `readFleetIdleVerdict` reads for the tool, so the page's headline for a linked window is the
 * answer's `total`. A day that is not a calendar day reads as unset (the default last-30-days
 * window) — a link built by hand with `to=Oct 31` or an instant would open thirty other days beside
 * an answer about October, without a word. So the keys and the writer live here.
 *
 * The answer's `previous_period` and `by_week`/`by_month` are not on the page; the link opens the
 * answer's whole period, the figure the page shows.
 *
 * `trucks.vehicles` is the Trucks tab's truck filter (⌘K's places, SIDEBAR-REDESIGN-PLAN Q-SB5): a
 * comma-joined list of VEHICLE IDS, the rows' own `vehicleId`, so "848" is truck 848 and not 1848 too, as
 * the tab's `?trucks.search=` box would read it. It carries the tab's scope (`useQueryState("trucks")`,
 * so the three tables never share a key) spelled out whole here, and the page reads it whole: the link
 * and the page then cannot join the scope to the key two ways.
 */
export const IDLING_QUERY_KEYS = { from: "from", to: "to", tab: "tab", truckIds: "trucks.vehicles" } as const;

/** The page's tabs a link may open on (`useIdlingPage`'s `TAB_KEYS`, less the equipment tab). */
export type IdlingLinkTab = "trucks" | "drivers";

/**
 * The page's query for an inclusive window of calendar days (`2026-10-01` … `2026-10-31`), and the
 * tab its rows are on when the answer listed trucks or drivers (AIN-2, `idle_report by=truck|driver`).
 * Without a window the page opens its own default (the last 30 days) — ⌘K's link to one truck says
 * nothing about dates. Trucks narrow the Trucks tab, so naming them opens that tab.
 */
export const idlingToQuery = (
  w: { from?: string; to?: string; vehicleIds?: readonly string[] },
  tab?: IdlingLinkTab,
): Record<string, string> => ({
  ...(w.from ? { [IDLING_QUERY_KEYS.from]: w.from.slice(0, 10) } : {}),
  ...(w.to ? { [IDLING_QUERY_KEYS.to]: w.to.slice(0, 10) } : {}),
  ...(w.vehicleIds?.length ? { [IDLING_QUERY_KEYS.tab]: "trucks", [IDLING_QUERY_KEYS.truckIds]: w.vehicleIds.join(",") } : tab ? { [IDLING_QUERY_KEYS.tab]: tab } : {}),
});
