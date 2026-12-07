/**
 * The Drug & alcohol page's URL (`/drug-alcohol`), ONE definition read by the page and written by ⌘K's
 * places (SIDEBAR-REDESIGN-PLAN Q-SB5; why a query string gets a contract: `fuelCostsLinkContract.ts`).
 *
 * A link to one driver opens the Results tab — every test Med-Stop holds for them — narrowed by DRIVER ID
 * (`person.driverId`). Each tab's list keys are scoped to the tab (`useProgramList`, `results.search`), so the
 * key is spelled whole here; the tab reads `drivers` under its `results` scope, and its test opens the tab
 * from this function's link, so the two cannot drift apart unnoticed.
 *
 * ⚠ The Results tab is a testing record (§382.401): the API sends it only to the roles
 * `canReadTestingRecords` admits, and the page draws no tab it was not sent. A link to it is offered to
 * those roles only — anybody else would land on the first tab with a driver filter that tab never reads.
 */
export const DRUG_ALCOHOL_QUERY_KEYS = { tab: "tab", resultsDrivers: "results.drivers" } as const;

export const DRUG_ALCOHOL_RESULTS_TAB = "results";

export function drugAlcoholResultsToQuery(f: { driverIds?: readonly string[] }): Record<string, string> {
  const K = DRUG_ALCOHOL_QUERY_KEYS;
  return {
    [K.tab]: DRUG_ALCOHOL_RESULTS_TAB,
    ...(f.driverIds?.length ? { [K.resultsDrivers]: f.driverIds.join(",") } : {}),
  };
}
