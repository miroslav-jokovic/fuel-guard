import type { Env } from "../../../env.js";

/**
 * The gate a `repair_bill` read passes before it spends (REPAIR-WORKER-PLAN RW-B1, D-RW4) — wired at the composition
 * root, the `document_read` queue handler, beside the other profiles' gates, because the reader must not depend on its
 * consumers (D-DR1). It lives with the bills worker's FleetPal-side code (`fleetpal/bills/`, lane B).
 *
 * The operator's switch, `REPAIR_BILL_READING`, OFF by default (D-RW18: the repair workers ship switched off). No
 * entitlement: the mail intake (RW-B3) queues a read only for orgs whose `repair_bills` worker is not off
 * (`repairBillOrgsOn`, repairSweeps.ts), and the worker's own switch (`ops_playbook_settings.mode`, RW-B4) decides
 * per org whether it acts. While this is off every bill waits `REPAIR_BILL_READ_WAIT_HOURS` and is then handed off
 * `read_never_finished` — set it `on` (SSM) before a Shadow week, or that week measures nothing (lane B audit B#5). No monthly budget (null = unlimited,
 * `withinBudget`'s convention): about 140 bills a month (REPAIR-WORKER-PLAN M2), most one page, and a re-read of the
 * same bytes is answered from the cache. A budget is a number the owner sets from a measured month.
 */
export function repairBillReadGate(env: Pick<Env, "REPAIR_BILL_READING">): { open: boolean; monthlyTokenBudget: number | null } {
  return { open: env.REPAIR_BILL_READING === "on", monthlyTokenBudget: null };
}
