/**
 * The Driver performance page's URL (`/driver-performance`), ONE definition read by the page and written by
 * ⌘K's places (SIDEBAR-REDESIGN-PLAN Q-SB5; why a query string gets a contract: `fuelCostsLinkContract.ts`).
 *
 * `drivers` is a comma-joined list of DRIVER IDS (`PerformanceDisplayRow.driverId`), so "Ana Petrovic" is
 * that one person and not every name holding "Ana", which is what the search box reads. The week is left
 * to the page: a link to one driver opens on the live week, as the page itself does.
 */
export const DRIVER_PERFORMANCE_QUERY_KEYS = { drivers: "drivers" } as const;

export function driverPerformanceToQuery(f: { driverIds?: readonly string[] }): Record<string, string> {
  return f.driverIds?.length ? { [DRIVER_PERFORMANCE_QUERY_KEYS.drivers]: f.driverIds.join(",") } : {};
}
