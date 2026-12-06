/**
 * The Dispatch board's open truck (`/assignments?truck=`) and the live map's arriving truck
 * (`/?tab=dispatch&truck=`), as ONE definition read by both pages and by every link into them — the
 * Loads page's truck cell, a load's facts, the board drawer's "On the map", and the ⌘K palette's
 * places (SIDEBAR-REDESIGN-PLAN.md D-SB10). See `fuelCostsLinkContract.ts` for why a query string gets
 * a contract; before this file the key was spelled by hand in five places.
 *
 * ── WHAT THE KEY HOLDS ───────────────────────────────────────────────────────────────────────────
 * The UNIT NUMBER as the fleet writes it ("848"), not the vehicle id, on both pages: the board finds its
 * row by `unitNumber`, the map finds its marker the same way, and it is the one value a person can read
 * in a URL (DISPATCH-BOARD-PLAN D-DB6). The board keeps it while its drawer is open; the map CONSUMES it
 * — selects and frames that truck, then drops the parameter — so a selection changed on the map never
 * leaves a URL naming another truck (`LiveMapWorkspace`).
 *
 * The board's `scope` is NOT needed to open a truck: the drawer looks the truck up among every row the
 * board returned, whichever scope the list is showing, so a dispatcher's "mine" never hides a linked truck.
 */
export const DISPATCH_BOARD_QUERY_KEYS = { truck: "truck" } as const;

/** The board drawer for one truck. */
export const dispatchBoardToQuery = (unitNumber: string): Record<string, string> => ({
  [DISPATCH_BOARD_QUERY_KEYS.truck]: unitNumber,
});

/** The Dashboard tab the live map is on (`DASHBOARD_TABS`), and the key the map reads its truck from. */
export const LIVE_MAP_TAB = "dispatch" as const;
export const LIVE_MAP_QUERY_KEYS = { tab: "tab", truck: DISPATCH_BOARD_QUERY_KEYS.truck } as const;

/** The live map, opened on one truck. */
export const liveMapToQuery = (unitNumber: string): Record<string, string> => ({
  [LIVE_MAP_QUERY_KEYS.tab]: LIVE_MAP_TAB,
  [LIVE_MAP_QUERY_KEYS.truck]: unitNumber,
});
