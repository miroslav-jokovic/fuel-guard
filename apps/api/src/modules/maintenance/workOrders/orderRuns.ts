import type { SupabaseClient } from "@supabase/supabase-js";
import {
  REPAIR_WORK_ORDER_SUBJECT_KIND,
  repairWorkOrdersPlaybook,
  playbookHoldLabel,
  type RepairWorkOrderRunDto,
  type RepairWorkOrderRunResponse,
} from "@silvicom/shared";
import { readLatestRunsBySubject, readRunTimeline } from "../../ops/index.js";

/**
 * The `repair_work_orders` worker's runs as Open work orders shows them (D-RW66; MAIN's answer Q5 of 2026-12-10): an
 * approved order the worker did not carry to FleetPal is listed "Stuck — not in FleetPal" with the reason in words and
 * a link to what the run did. A held or failed run must be visible before any worker is switched on.
 *
 * Both reads are ops' own (`readLatestRunsBySubject`, `readRunTimeline`), through its index — the `maintenance -> ops`
 * edge MAIN allowed for this (`check-feature-boundaries.mjs`). The playbook's key, subject kind and hold words are the
 * shared declaration's, so nothing here restates them.
 */
const KEY = repairWorkOrdersPlaybook.key;

/** Only these orders are the worker's to carry; an order in any other status gets no run read. */
const CARRIED = new Set(["approved", "in_fleetpal"]);

export async function readOrderRuns(
  admin: SupabaseClient,
  orgId: string,
  orders: ReadonlyArray<{ id: string; status: string }>,
): Promise<Map<string, RepairWorkOrderRunDto>> {
  const ids = orders.filter((o) => CARRIED.has(o.status)).map((o) => o.id);
  if (ids.length === 0) return new Map();
  return readLatestRunsBySubject(admin, orgId, KEY, REPAIR_WORK_ORDER_SUBJECT_KIND, ids);
}

/**
 * One order's own newest run, step by step, or null when this org's order has none. The run is found BY the order (its
 * subject), never by a run id from the browser, so the route cannot be pointed at another playbook's run.
 */
export async function readOrderRunTimeline(admin: SupabaseClient, orgId: string, orderId: string): Promise<RepairWorkOrderRunResponse | null> {
  const latest = (await readLatestRunsBySubject(admin, orgId, KEY, REPAIR_WORK_ORDER_SUBJECT_KIND, [orderId])).get(orderId);
  if (!latest) return null;
  const timeline = await readRunTimeline(admin, orgId, latest.runId);
  if (!timeline) return null;
  const holdLabels = Object.fromEntries(
    Object.keys(repairWorkOrdersPlaybook.holdLabels ?? {}).flatMap((h) => {
      const label = playbookHoldLabel(repairWorkOrdersPlaybook, h);
      return label ? [[h, label] as const] : [];
    }),
  );
  return { timeline, holdLabels };
}
