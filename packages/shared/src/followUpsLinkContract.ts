/**
 * The follow-up desks' URL (`/shop/follow-ups`, `/safety/follow-ups`, `/loads/follow-ups` — one page,
 * `FollowUpsPage.vue`, one screen per desk, D-ORC41), ONE definition read by the page and written by
 * ⌘K's places (SIDEBAR-REDESIGN-PLAN Q-SB5; why a query string gets a contract: `fuelCostsLinkContract.ts`).
 *
 * - `trucks` is a comma-joined list of VEHICLE IDS, the key and the vocabulary the fuel pages already
 *   share (`FUEL_COSTS_QUERY_KEYS.trucks`). A line names its truck by roster id (`FollowUpLine.truck.id`),
 *   so the filter is the truck itself, never its number: `?search=848` also listed 1848's lines, the
 *   imprecision the owner reported on 2026-12-06. A line whose truck the roster does not know (id null)
 *   matches no truck filter — it is not that truck as far as anybody can tell.
 * - `view` is the desk's view; absent is Today (what needs somebody now). A link to one truck's lines
 *   opens on All open (`all`), because a reader asking "what is open on 848" means all of it — Today
 *   would hide a line set aside until next week and say the truck has nothing.
 */
export const FOLLOW_UPS_QUERY_KEYS = { trucks: "trucks", view: "view" } as const;

/** The view that lists every open line (`deskViews.ts`'s `DESK_VIEWS`, which the page checks a link against). */
export const FOLLOW_UPS_ALL_OPEN_VIEW = "all";

export interface FollowUpsLinkFilters {
  vehicleIds?: readonly string[];
  allOpen?: boolean;
}

export function followUpsToQuery(f: FollowUpsLinkFilters): Record<string, string> {
  const K = FOLLOW_UPS_QUERY_KEYS;
  const q: Record<string, string> = {};
  if (f.vehicleIds?.length) q[K.trucks] = f.vehicleIds.join(",");
  if (f.allOpen) q[K.view] = FOLLOW_UPS_ALL_OPEN_VIEW;
  return q;
}
