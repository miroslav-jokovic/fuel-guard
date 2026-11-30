import { ingestDefects, ingestExpirations, issuesIngest } from "./condition.js";
import { ingestPmSchedules, ingestUnits, metersIngest } from "./equipment.js";
import { jobItemsIngest, jobsIngest, serviceHistoryIngest, workOrdersIngest } from "./repair.js";
import { poInvoicesIngest, poItemsIngest, poPaymentsIngest, purchaseOrdersIngest } from "./purchasing.js";
import { ingestShops, vendorsIngest } from "./reference.js";
import { vendorLocationsIngest } from "./vendorLocations.js";
import { ingestParts } from "./parts.js";
import { ingestShelf } from "./shelf.js";
import { runIngest } from "./run.js";
import type { IngestContext, IngestResult } from "./types.js";

/**
 * The repair-record sweep (FLEETPAL-INTEGRATION-PLAN.md F6).
 *
 * ── THE ORDER IS DELIBERATE, AND IT IS NOT A DEPENDENCY ───────────────────────────────────────
 * Nothing here requires its parents to be staged first — 0349 has no foreign keys between these
 * tables precisely so that a delta sweep can deliver a job whose work order did not change. The
 * order is about what a HALF-FINISHED sweep leaves behind: references first, then the work order,
 * then what was done on it, then the closed record. A sweep that dies in the middle then leaves a
 * prefix that reads consistently rather than line items whose job has never been seen.
 *
 * ── ⚠ ONE RESOURCE'S FAILURE DOES NOT STOP THE OTHERS ─────────────────────────────────────────
 * Each ingest records its own failure against its own row in `fleetpal_sync_state` and leaves its
 * own position where it was. So a vendor-side 500 on `job-items` costs that resource one cycle and
 * no others — the alternative, an exception that abandons the sweep, would let one bad collection
 * freeze the watermark of every collection behind it, and the symptom would be "FleetPal stopped
 * syncing" with one real cause hidden behind seven stalled ones.
 */
export async function sweepRepairRecord(ctx: IngestContext): Promise<IngestResult[]> {
  const results: IngestResult[] = [];
  // Units first: a work order arriving for a truck FleetPal added this morning then already has its
  // unit row, and `resolveStagedUnits`, after the sweep, sees every unit this one brought in.
  results.push(await ingestUnits(ctx));
  results.push(await runIngest(ctx, vendorsIngest));
  // REPAIR-SEARCH-PLAN RS1: the stores, right after the vendors they belong to and before the purchase
  // orders that name them, so a new store and its first order land in the same sweep.
  results.push(await runIngest(ctx, vendorLocationsIngest));
  results.push(await ingestShops(ctx));
  // F12: the catalogue, written through maintenance's own writer rather than a mirror.
  results.push(await ingestParts(ctx));
  results.push(await runIngest(ctx, workOrdersIngest));
  results.push(await runIngest(ctx, jobsIngest));
  results.push(await runIngest(ctx, jobItemsIngest));
  results.push(await runIngest(ctx, serviceHistoryIngest));
  // The invoice bridge (F9b). After the work order it points at, for the same reason as everything
  // above it — a purchase order whose repair has never been staged reads as an orphan rather than
  // as the ordinary delta it is. 0351 has no foreign key to make that an error.
  results.push(await runIngest(ctx, purchaseOrdersIngest));
  results.push(await runIngest(ctx, poInvoicesIngest));
  // The money control's two (MAINTENANCE-MONEY-CONTROL-PLAN.md C1): after the order and invoice
  // they point at, for the same orphan reason. Both watermark; `updated_after` measured exclusive.
  results.push(await runIngest(ctx, poPaymentsIngest));
  results.push(await runIngest(ctx, poItemsIngest));
  // F13: the shelf, after everything it reads — the part lines and purchase-order lines it turns into
  // movements, and the work orders and units it labels them with — and before the bounded re-read
  // tier, so a sweep that dies late has still moved the shelf.
  results.push(await ingestShelf(ctx));
  results.push(await runIngest(ctx, metersIngest));
  results.push(await ingestPmSchedules(ctx));
  // F7's bounded-re-read tier, last: it is the only part that does not watermark, so a sweep that
  // dies before it costs a re-read of an open list rather than a window of history.
  results.push(await runIngest(ctx, issuesIngest));
  results.push(await ingestDefects(ctx));
  results.push(await ingestExpirations(ctx));
  return results;
}

export { runIngest } from "./run.js";
export { poInvoicesIngest, poItemsIngest, poPaymentsIngest, purchaseOrdersIngest } from "./purchasing.js";
export { ingestDefects, ingestExpirations, issuesIngest } from "./condition.js";
export { ingestPmSchedules, ingestUnits, metersIngest } from "./equipment.js";
export { jobItemsIngest, jobsIngest, serviceHistoryIngest, workOrdersIngest } from "./repair.js";
export { ingestShops, vendorsIngest } from "./reference.js";
export { vendorLocationsIngest } from "./vendorLocations.js";
export type { IngestContext, IngestResult, ResourceIngest } from "./types.js";
export { ingestParts, toCandidate as toFleetpalPartCandidate } from "./parts.js";
export { ingestShelf, SHELF_RESOURCE } from "./shelf.js";
export type { ShelfResult, ShelfTally } from "./shelf.js";
