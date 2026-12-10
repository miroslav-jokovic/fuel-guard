// src/orchestration/ — the repair workers' five-minute sweep (REPAIR-WORKER-PLAN RW-F1w, D-RW31, D-RW51). It starts
// runs; it decides nothing. The runner reads each playbook's mode before every action (ORC-K3) and cancels a run whose
// playbook is `off` (KILL_SWITCH), so a detector here never reads a mode itself — the tires' rule (D-RW48).
//
// ── WHY ITS OWN SCHEDULER ────────────────────────────────────────────────────────────────────────────────────────
// The tire and breakdown detectors ride the warning desk's pass because that pass has just collected their very
// signals (warningDesk.ts). A 360 repair work order is not a Samsara signal: an org with FleetPal and no Samsara token
// would never be swept there, and the Samsara kill switch would stop orders reaching FleetPal. So the sweep iterates
// the orgs that can reach FleetPal at all (`orgsWithFleetpal`).
//
// RW-B4w (D-RW48, D-RW54): lane B's `repair_bills` detector rides the same tick, over a different org list — the
// orgs the mail gateway reads a repair-bills mailbox for (lane M's `orgsWithRepairBillMailbox`, derived from 0738 +
// 0741, never restated). One repair tick, not one per lane. The mover that feeds that detector is lane B's own
// two-minute `startBillIntakeScheduler` (schedulers.ts), handed `repairBillOrgsOn` below.
//
// Lane `general` (schedulers.ts), one process fleet-wide; registered in docs/WORKER-DEPLOYMENT.md.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { orgPlaybookMode, repairBillsPlaybook } from "@silvicom/shared";
import { billMoverOrgs, orgsWithRepairBillMailbox } from "../modules/broker-mail/index.js";
import { orgsWithFleetpal } from "../modules/fleetpal/index.js";
import { listRepairWorkOrdersToCarry } from "../modules/maintenance/index.js";
import { supabaseOpsStore, type OpsStore } from "../modules/ops/index.js";
import { sweepRepairBills } from "./playbooks/repairBills/index.js";
import { startRepairWorkOrderRuns } from "./playbooks/repairWorkOrders/index.js";

/** The `repair_work_orders` playbook's cadence (RW-W4): an approval reaches FleetPal within five minutes. */
export const REPAIR_SWEEP_INTERVAL_MS = 5 * 60_000;
/** First tick after the deploy window (docs/MIGRATION-DISCIPLINE.md §the-deploy-window). */
const FIRST_DELAY_MS = 6 * 60_000;

export interface RepairSweepResult {
  /** Runs started for 360 repair work orders this pass; null when the org's sweep failed (logged, never thrown). */
  workOrderRuns: number | null;
}

/** One org's sweep. Each part fails alone: an order sweep failing never stops the next org or the next part. */
export async function sweepRepairs(admin: SupabaseClient, store: OpsStore, orgId: string): Promise<RepairSweepResult> {
  let workOrderRuns: number | null = null;
  try {
    workOrderRuns = (await startRepairWorkOrderRuns(store, orgId, await listRepairWorkOrdersToCarry(admin, orgId))).started;
  } catch (e) {
    console.error(`[repair-sweeps] work order sweep failed for org ${orgId}:`, e instanceof Error ? e.message : e);
  }
  return { workOrderRuns };
}

export function startRepairSweeps(env: Env): void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const admin = getSupabaseAdmin(env);
      const store = supabaseOpsStore(admin);
      for (const orgId of await orgsWithFleetpal(admin)) {
        const r = await sweepRepairs(admin, store, orgId);
        if (r.workOrderRuns) console.log(`[repair-sweeps] org ${orgId}: ${r.workOrderRuns} work order run(s) started`);
      }
      // A failed org list throws (lane M's reader, on purpose): logged here, and the work orders above still ran.
      try {
        const bills = await sweepRepairBills(admin, store, await orgsWithRepairBillMailbox(admin));
        if (bills.started || bills.failed || bills.failedOrgs) console.log(`[repair-sweeps] bills: ${bills.started} run(s) started, ${bills.failed} bill(s) marked failed, ${bills.failedOrgs} org(s) failed`);
      } catch (e) {
        console.error("[repair-sweeps] bills sweep failed:", e instanceof Error ? e.message : e);
      }
    } catch (e) {
      console.error("[repair-sweeps] tick failed:", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, FIRST_DELAY_MS);
  setInterval(tick, REPAIR_SWEEP_INTERVAL_MS);
}

/**
 * Lane B's bill mover's `orgsOn` (RW-B3, D-RW18): the orgs with a repair-bills mailbox OR with bills still waiting
 * in the inbox (lane M's `billMoverOrgs` — audit M#3: a bill stored before its mailbox was removed is still moved)
 * whose `repair_bills` worker is not off. Moving a bill starts its read, a model call, so an org that switched the worker
 * off keeps its bills in the inbox untouched. "Off" is the runner's own test, read through the store and decided by
 * shared's `orgPlaybookMode` — exactly what cancels a run (`runner.ts`, KILL_SWITCH), never a copy of it: the global
 * `ops.disabled` (which also reads true when it cannot be read — fail closed), then the playbook's row under the org's
 * `*` cap. No settings row is Shadow (`watch`), which moves and reads, because Shadow is how the reading is measured.
 */
export async function repairBillOrgsOn(
  admin: SupabaseClient,
  store: OpsStore = supabaseOpsStore(admin),
  candidates: () => Promise<string[]> = () => billMoverOrgs(admin),
): Promise<string[]> {
  const on: string[] = [];
  for (const orgId of await candidates()) {
    const sw = await store.readSwitches(orgId, repairBillsPlaybook.key);
    if (!sw.globalDisabled && orgPlaybookMode(sw.playbookMode, sw.orgCap) !== "off") on.push(orgId);
  }
  return on;
}
