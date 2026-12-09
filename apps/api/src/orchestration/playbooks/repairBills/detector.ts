// The `repair_bills` detector's pass (RW-B4; D-RW48: detectors do not read the mode — `startSourceRuns` does): for
// each org MAIN's schedule hands it, a run per open bills-ledger row. One org's failure never stops the others and
// never fails the pass, as the tire and idling detectors.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OpsStore } from "../../../modules/ops/index.js";
import { openBillMails } from "../../../modules/fleetpal/index.js";
import { startRepairBillRuns } from "./runtime.js";

export async function sweepRepairBills(admin: SupabaseClient, store: OpsStore, orgIds: readonly string[]): Promise<{ started: number; failedOrgs: number }> {
  let started = 0;
  let failedOrgs = 0;
  for (const orgId of orgIds) {
    try {
      started += (await startRepairBillRuns(store, orgId, await openBillMails(admin, orgId))).started;
    } catch (e) {
      failedOrgs += 1;
      console.error(`[repair-bills] detector failed for org ${orgId}:`, e instanceof Error ? e.message : e);
    }
  }
  return { started, failedOrgs };
}
