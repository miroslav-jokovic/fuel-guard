// src/orchestration/ — the repair workers' five-minute sweep (REPAIR-WORKER-PLAN RW-F1w, D-RW31, D-RW51). It starts
// runs; it decides nothing. The runner reads each playbook's mode before every action (ORC-K3) and cancels a run whose
// playbook is `off` (KILL_SWITCH), so a detector here never reads a mode itself — the tires' rule (D-RW48).
//
// ── WHY ITS OWN SCHEDULER ────────────────────────────────────────────────────────────────────────────────────────
// The tire and breakdown detectors ride the warning desk's pass because that pass has just collected their very
// signals (warningDesk.ts). A 360 repair work order is not a Samsara signal: an org with FleetPal and no Samsara token
// would never be swept there, and the Samsara kill switch would stop orders reaching FleetPal. So the sweep iterates
// the orgs that can reach FleetPal at all (`orgsWithFleetpal`). Lane B's `repair_bills` detector and lane M's inbox
// mover join this tick per D-RW48/D-RW54 when they land — one repair tick, not one per lane.
//
// Lane `general` (schedulers.ts), one process fleet-wide; registered in docs/WORKER-DEPLOYMENT.md.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { orgsWithFleetpal } from "../modules/fleetpal/index.js";
import { listRepairWorkOrdersToCarry } from "../modules/maintenance/index.js";
import { supabaseOpsStore, type OpsStore } from "../modules/ops/index.js";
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
    } catch (e) {
      console.error("[repair-sweeps] tick failed:", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, FIRST_DELAY_MS);
  setInterval(tick, REPAIR_SWEEP_INTERVAL_MS);
}
