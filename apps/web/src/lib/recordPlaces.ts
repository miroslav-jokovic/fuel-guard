import type { RouteLocationRaw } from "vue-router";
import { LiveLocationIcon, type Icon } from "@silvicom/ui/icons";
import {
  LIVE_MAP_TAB,
  SURFACES,
  canReadTestingRecords,
  dispatchBoardToQuery,
  driverPerformanceToQuery,
  drugAlcoholResultsToQuery,
  fuelAlertsToQuery,
  fuelCardsToQuery,
  fuelCostsToQuery,
  fuelLogToQuery,
  fuelProblemsToQuery,
  followUpsToQuery,
  idlingToQuery,
  liveMapToQuery,
  loadsToQuery,
  roadsideInspectionsToQuery,
  surfaceGateAllows,
  trainingProgressToQuery,
  type Gated,
  type SectionClaim,
  type UserRole,
} from "@silvicom/shared";
import { DASHBOARD_TABS } from "@/features/dashboard/dashboardTabs";
import type { PaletteEntry } from "./commandPalette";
import type { RecordKind } from "./recordSearch";

/**
 * Every page a found record can be opened ON, not just its own (SIDEBAR-REDESIGN-PLAN.md D-SB10).
 *
 * The owner, 2026-12-06: "we have multiple pages where we have some items like truck number, and it is
 * showing only Vehicles page when I type 848". ⌘K found truck 848 and could send it to one place, its
 * Vehicles detail — while the same truck is on the live map, the Dispatch board, Loads, its shop file,
 * the three follow-up desks, Idling, its roadside record and five fuel pages. Under an exact match the palette now lists those pages, each opened narrowed to
 * that one truck: "848 → On the map", "848 → Fuel log", and so on.
 *
 * ── EVERY LINK IS ITS PAGE'S OWN CONTRACT ────────────────────────────────────────────────────────
 * A place does not spell a query string. It calls the link contract the page itself reads
 * (`fuelLogToQuery`, `loadsToQuery`, `dispatchBoardToQuery` …), the same ones Ask AI's `open_view`
 * builds its links with (F21 Step 5). So "which key, and is it a unit number or a vehicle id" — Fuel
 * log keys on the EFS unit TEXT, Fuel costs on vehicle IDS, the board on the unit number — is answered
 * once, by the page, and a page that renames a key cannot leave a dead link here.
 *
 * ── ONLY PAGES THAT NARROW TO EXACTLY THIS RECORD ────────────────────────────────────────────────
 * A place is listed only when its page has a filter that selects THIS record and nothing else — an id,
 * or a unit number matched whole. A page whose only way in is a free-text search box is not here:
 * `?search=848` there also finds 1848 and every load whose number holds 848, which is the imprecision the
 * owner reported. Every page below gained its exact filter for this list (Q-SB5).
 *
 * Pages a record appears on that are left out on purpose (Q-SB5, 2026-12-06/07), because the record's own
 * page already shows the same thing, matched to the roster row rather than by text, under the same grant:
 * Open work orders, Open defects and Annual inspections (all three on the unit's shop file, "Maintenance"
 * below); Tolls (the page holds statements and the tag register, not a truck's tolls; the truck page shows
 * its tags).
 *
 * ── WHO SEES A PLACE: THE TWO QUESTIONS THE RECORDS ALREADY ASK ─────────────────────────────────
 * The page (or, for a detail route, its parent list — D-SURF8) must be in the caller's palette, which
 * is the sidebar's answer and so carries the org's modules; AND the link must open, which is the router
 * guard's answer (`useOpens`). A place inside a page's TAB also passes that tab's own gate, read from
 * the tab catalogue (`DASHBOARD_TABS`) — a fleet manager without Dispatch has a Dashboard but no live
 * map. Nothing here restates a permission.
 *
 * Names are the page's sidebar name from `SURFACES`, except where a place is a record page rather than
 * a list (`name` below says why for each).
 */

export interface RecordRef {
  id: string;
  /** What the office calls it — the unit number for a truck or trailer, a driver's name. */
  name: string;
}

export interface RecordPlace {
  key: string;
  kind: RecordKind;
  /** The `SURFACES` entry whose page this opens. Its path is the link's path; its label the row's name. */
  surfaceKey: string;
  /** Only where the surface's label would misname the place; each use says why. */
  name?: string;
  icon?: Icon;
  /** A tab's own gate, for a place on one tab of a page. */
  gate?: Gated;
  /** Where it lives, on the row's right, when the page's sidebar group would not say (a Dashboard tab). */
  section?: string;
  /**
   * A rule of the shared auth module the place's TAB answers to, where that tab is a regulated record the
   * page's own gate does not cover — the Drug & alcohol Results tab (`canReadTestingRecords`, §382.401).
   */
  allows?: (role: UserRole | null) => boolean;
  /** Route params for a detail path, and the query, from the page's link contract. */
  link: (r: RecordRef) => { params?: Record<string, string>; query?: Record<string, string> };
}

const liveMapTab = DASHBOARD_TABS.find((t) => t.key === LIVE_MAP_TAB);

/** In the order a person most often wants them: where it is and what it is doing, then the money. */
export const RECORD_PLACES: readonly RecordPlace[] = [
  {
    key: "live-map",
    kind: "truck",
    surfaceKey: "dashboard",
    // The Dashboard is the surface, but the place is its map: "Dashboard" would not say where it opens.
    // The words are the Dispatch board drawer's own link to the same place.
    name: "On the map",
    icon: LiveLocationIcon,
    // The tab's own gate and name: "Dispatch", where the map is, rather than no word at all.
    ...(liveMapTab ? { gate: liveMapTab, section: liveMapTab.label } : {}),
    link: (r) => ({ query: liveMapToQuery(r.name) }),
  },
  { key: "dispatch-board", kind: "truck", surfaceKey: "dispatch.assignments", link: (r) => ({ query: dispatchBoardToQuery(r.name) }) },
  // `scope=all`: a dispatcher's Loads opens on their own fleets (D-DB3), and the truck asked for may not be one.
  { key: "loads", kind: "truck", surfaceKey: "dispatch.loads", link: (r) => ({ query: loadsToQuery({ vehicleId: r.id, scope: "all" }) }) },
  // The three follow-up desks are one page (D-ORC41) with one truck filter; each is its own section's
  // screen, so each is its own place, kept or dropped by that section's grant like any page.
  { key: "route-follow-ups", kind: "truck", surfaceKey: "dispatch.route-follow-ups", link: (r) => ({ query: followUpsToQuery({ vehicleIds: [r.id], allOpen: true }) }) },
  {
    key: "shop",
    kind: "truck",
    surfaceKey: "maintenance.units.detail",
    // The surface's label is "Truck or trailer", the detail page's generic title. The place is the
    // unit's shop file — work orders, defects, inspections, equipment — under the Maintenance group.
    name: "Maintenance",
    link: (r) => ({ params: { kind: "tractor", id: r.id } }),
  },
  { key: "shop-follow-ups", kind: "truck", surfaceKey: "maintenance.follow-ups", link: (r) => ({ query: followUpsToQuery({ vehicleIds: [r.id], allOpen: true }) }) },
  { key: "safety-follow-ups", kind: "truck", surfaceKey: "safety.follow-ups", link: (r) => ({ query: followUpsToQuery({ vehicleIds: [r.id], allOpen: true }) }) },
  { key: "idling", kind: "truck", surfaceKey: "safety.idling", link: (r) => ({ query: idlingToQuery({ vehicleIds: [r.id] }) }) },
  // A safety reader without the shop has no shop file, so the roadside record is their door to a unit's inspections.
  { key: "roadside", kind: "truck", surfaceKey: "safety.roadside-inspections", link: (r) => ({ query: roadsideInspectionsToQuery({ unitIds: [r.id] }) }) },
  { key: "fuel-log", kind: "truck", surfaceKey: "fuel.log", link: (r) => ({ query: fuelLogToQuery({ units: [r.name] }) }) },
  { key: "fuel-costs", kind: "truck", surfaceKey: "fuel.spend", link: (r) => ({ query: fuelCostsToQuery({ vehicleIds: [r.id] }) }) },
  { key: "fuel-problems", kind: "truck", surfaceKey: "fuel.exceptions", link: (r) => ({ query: fuelProblemsToQuery({ vehicleIds: [r.id] }) }) },
  { key: "fuel-alerts", kind: "truck", surfaceKey: "safety.alerts", link: (r) => ({ query: fuelAlertsToQuery({ vehicleIds: [r.id] }) }) },
  // The page matches the card's EFS unit prompt whole, so the unit number as the fleet spells it.
  { key: "fuel-cards", kind: "truck", surfaceKey: "fuel.cards", link: (r) => ({ query: fuelCardsToQuery({ unit: r.name }) }) },

  {
    key: "shop",
    kind: "trailer",
    surfaceKey: "maintenance.units.detail",
    name: "Maintenance",
    link: (r) => ({ params: { kind: "trailer", id: r.id } }),
  },
  { key: "roadside", kind: "trailer", surfaceKey: "safety.roadside-inspections", link: (r) => ({ query: roadsideInspectionsToQuery({ unitIds: [r.id] }) }) },

  { key: "loads", kind: "driver", surfaceKey: "dispatch.loads", link: (r) => ({ query: loadsToQuery({ driverId: r.id, scope: "all" }) }) },
  { key: "performance", kind: "driver", surfaceKey: "safety.driver-performance", link: (r) => ({ query: driverPerformanceToQuery({ driverIds: [r.id] }) }) },
  {
    key: "drug-alcohol",
    kind: "driver",
    surfaceKey: "safety.drug-alcohol",
    allows: canReadTestingRecords,
    link: (r) => ({ query: drugAlcoholResultsToQuery({ driverIds: [r.id] }) }),
  },
  { key: "training", kind: "driver", surfaceKey: "safety.training", link: (r) => ({ query: trainingProgressToQuery({ driverIds: [r.id] }) }) },
];

/** `/shop/units/:kind/:id` with its params filled, plus the query — a string `RouterLink` and `useOpens` both take. */
export function placeHref(path: string, link: ReturnType<RecordPlace["link"]>): string {
  const filled = path.replace(/:([A-Za-z]+)/g, (_, p: string) => encodeURIComponent(link.params?.[p] ?? ""));
  const qs = new URLSearchParams(link.query ?? {}).toString();
  return qs ? `${filled}?${qs}` : filled;
}

export interface PlaceCaller {
  /** The caller's palette — the sidebar's answer, modules included. */
  entries: readonly PaletteEntry[];
  /** The router guard's answer for a link. */
  opens: (to: RouteLocationRaw) => boolean;
  role: UserRole | null;
  sections: SectionClaim | null;
}

/**
 * The places this caller may open for one record, as palette rows. Each row carries the record's name in
 * `under`, so it reads (and is announced) as "848 — Fuel log" and is drawn beneath its record.
 */
export function placesFor(kind: RecordKind, record: RecordRef, caller: PlaceCaller): PaletteEntry[] {
  const out: PaletteEntry[] = [];
  for (const place of RECORD_PLACES) {
    if (place.kind !== kind) continue;
    const surface = SURFACES.find((s) => s.key === place.surfaceKey);
    if (!surface) continue;
    const listEntry = caller.entries.find((e) => e.key === (surface.parent ?? surface.key));
    if (!listEntry) continue;
    if (place.gate && !surfaceGateAllows(place.gate, caller.role, caller.sections)) continue;
    if (place.allows && !place.allows(caller.role)) continue;
    const to = placeHref(surface.path, place.link(record));
    if (!caller.opens(to)) continue;
    out.push({
      key: `place:${kind}:${record.id}:${place.key}`,
      name: place.name ?? surface.label,
      to,
      icon: place.icon ?? listEntry.icon,
      section: place.section ?? listEntry.section,
      under: record.name,
    });
  }
  return out;
}
