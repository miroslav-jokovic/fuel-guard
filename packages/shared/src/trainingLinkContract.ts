/**
 * The Training page's URL (`/training`), ONE definition read by the page and written by ⌘K's places
 * (SIDEBAR-REDESIGN-PLAN Q-SB5; why a query string gets a contract: `fuelCostsLinkContract.ts`).
 *
 * A link to one driver opens the Progress tab (`view=progress`) — what they were sent and how far they got —
 * narrowed by DRIVER ID (`TrainingAssignmentRow.driverId`). A person sent the link by phone number, outside
 * the roster (0663), has no id and matches no driver filter: they are not that driver.
 */
export const TRAINING_QUERY_KEYS = { view: "view", drivers: "drivers" } as const;

export const TRAINING_PROGRESS_VIEW = "progress";

export function trainingProgressToQuery(f: { driverIds?: readonly string[] }): Record<string, string> {
  const K = TRAINING_QUERY_KEYS;
  return { [K.view]: TRAINING_PROGRESS_VIEW, ...(f.driverIds?.length ? { [K.drivers]: f.driverIds.join(",") } : {}) };
}
