import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../../../env.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { moveBillInbox, type MoveCounts } from "../../broker-mail/index.js";
import { openRepairBillRun } from "./billMails.js";

/**
 * Every two minutes, move each repair bill the mail gateway stored into document intake and the bills ledger
 * (REPAIR-WORKER-PLAN RW-B3; RW-M2's `moveBillInbox` with lane B's opener).
 *
 * ── SWITCHED WITH THE BILLS WORKER, PER ORG (D-RW18) ────────────────────────────────────────────────
 * "Built off, switched per worker per org (`ops_playbook_settings.mode`)". Moving a bill starts its read, which
 * costs a model call, so an org whose `repair_bills` worker is off has its bills left in the inbox untouched.
 * Which orgs are on is the ops harness's answer, not this module's: `orgsOn` is injected by the coordinator from
 * the ops module's own settings reader (it is not exported from `modules/ops` today, and a module may not import
 * another's internals — lint:boundaries, D-ARC1). A copy of the mode rule here would be a second source of truth
 * for "is the worker on" (CLAUDE.md, no workarounds).
 *
 * Runs in the scheduler lane "general" (schedulers.ts): one process fleet-wide holds that lane's lease. Two
 * movers racing would still settle once each — intake dedupes by bytes and the ledger by (org, message, SHA-256).
 */
export const BILL_INTAKE_INTERVAL_MS = 2 * 60_000;

export interface BillIntakeDeps {
  /** Org ids whose `repair_bills` worker is not off (own mode, the org's `*` cap, and `ops.disabled`). */
  orgsOn: (admin: SupabaseClient) => Promise<string[]>;
  /** Injected for tests. */
  move?: typeof moveBillInbox;
}

export async function runBillIntake(admin: SupabaseClient, env: Env, deps: BillIntakeDeps): Promise<Map<string, MoveCounts>> {
  const out = new Map<string, MoveCounts>();
  for (const orgId of await deps.orgsOn(admin)) {
    out.set(orgId, await (deps.move ?? moveBillInbox)(admin, env, orgId, { open: openRepairBillRun }));
  }
  return out;
}

export function startBillIntakeScheduler(env: Env, deps: BillIntakeDeps): () => void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.log("[repair-bill-intake] off — needs Supabase");
    return () => {};
  }
  let running = false;
  const tick = async () => {
    if (running) return; // a 25 MB file's intake takes seconds; never overlap the next tick
    running = true;
    try {
      for (const [orgId, c] of await runBillIntake(getSupabaseAdmin(env), env, deps)) {
        if (c.moved || c.kept) console.log(`[repair-bill-intake] org ${orgId}: moved ${c.moved}, kept ${c.kept}`);
        // `intake_pending` is the normal first pass of a new file (billMails.ts), not a failure worth a line.
        const real = c.errors.filter((e) => !e.includes("intake_pending"));
        if (real.length) console.error(`[repair-bill-intake] org ${orgId}: ${real.length} kept for retry — ${real.slice(0, 3).join("; ")}`);
      }
    } catch (e) {
      console.error("[repair-bill-intake] run FAILED:", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, BILL_INTAKE_INTERVAL_MS);
  console.log(`[repair-bill-intake] on — every ${BILL_INTAKE_INTERVAL_MS / 60_000} min, for orgs whose repair_bills worker is not off`);
  return () => clearInterval(timer);
}
