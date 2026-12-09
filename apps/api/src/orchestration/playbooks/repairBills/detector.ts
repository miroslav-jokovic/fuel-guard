// The `repair_bills` detector's pass (RW-B4; D-RW48: detectors do not read the mode — `startSourceRuns` does): for
// each org MAIN's schedule hands it, a run per open bills-ledger row, then the bills whose runs are used up are marked
// `failed` on the ledger (lane B audit B#6). One org's failure never stops the others and never fails the pass, as
// the tire and idling detectors.
import type { SupabaseClient } from "@supabase/supabase-js";
import { repairBillsPlaybook } from "@silvicom/shared";
import type { OpsStore } from "../../../modules/ops/index.js";
import { markBillMailFailed, openBillMails } from "../../../modules/fleetpal/index.js";
import { REPAIR_BILL_SOURCE_KIND, startRepairBillRuns, usedUpBills } from "./runtime.js";

export async function sweepRepairBills(
  admin: SupabaseClient,
  store: OpsStore,
  orgIds: readonly string[],
  now: Date = new Date(),
): Promise<{ started: number; failed: number; failedOrgs: number }> {
  let started = 0;
  let failed = 0;
  let failedOrgs = 0;
  for (const orgId of orgIds) {
    try {
      const rows = await openBillMails(admin, orgId);
      started += (await startRepairBillRuns(store, orgId, rows)).started;
      const received = rows.filter((r) => r.state === "received");
      if (received.length === 0) continue;
      const since = new Date(Math.min(...received.map((r) => Date.parse(r.firstSeenAt)))).toISOString();
      const prior = await store.runsForSources(orgId, repairBillsPlaybook.key, REPAIR_BILL_SOURCE_KIND, received.map((r) => r.id), since);
      for (const u of usedUpBills(prior, received)) {
        await markBillMailFailed(admin, orgId, u.id, u.why, u.runs, now);
        failed += 1;
      }
    } catch (e) {
      failedOrgs += 1;
      console.error(`[repair-bills] detector failed for org ${orgId}:`, e instanceof Error ? e.message : e);
    }
  }
  return { started, failed, failedOrgs };
}
