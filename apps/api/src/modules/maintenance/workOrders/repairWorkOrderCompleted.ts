import type { SupabaseClient } from "@supabase/supabase-js";
import type { RepairWorkOrderStatus } from "@silvicom/shared";
import { act, isRepairWorkOrderRefusal, refuse, type Moved, type RepairWorkOrderRefusal } from "./repairWorkOrders.js";

/**
 * Lane F (audit F#5, D-RW63; MAIN's answers of 2026-12-10): once FleetPal shows the work order COMPLETED or CLOSED,
 * the FleetPal write records it on the 360 order as the worker run `runId` — 0737's `completed` act, `in_fleetpal →
 * completed`, which also stamps `closed_at`. Without it a finished order stays `in_fleetpal` for ever and the Open
 * work orders page fills with repairs that are done.
 *
 * Shaped like `recordFleetpalIds`: it reads the order's version itself and tries once more on a `conflict`, because
 * an executor holds no screen to go stale and completion is the same fact at any version. An order already
 * `completed` answers as it is, `completed: false`, and writes nothing — the executor calls this also when FleetPal
 * already showed COMPLETED on an earlier attempt, and that retry must not read as a failure (0737 would refuse it
 * RW003). Any other status is 0737's to refuse (`not_allowed`): only an order FleetPal holds can be completed.
 *
 * In its own file because `repairWorkOrders.ts` is near the 500-line budget (`lint:filesize`).
 */
export async function recordRepairOrderCompleted(
  admin: SupabaseClient,
  orgId: string,
  runId: string,
  id: string,
): Promise<(Moved & { completed: boolean }) | RepairWorkOrderRefusal> {
  let last: Moved | RepairWorkOrderRefusal = refuse("not_found", "Work order not found");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data, error } = await admin.from("repair_work_orders").select("id, status, version").eq("org_id", orgId).eq("id", id).maybeSingle();
    if (error) throw new Error(`read repair_work_orders: ${error.message}`);
    if (!data) return refuse("not_found", "Work order not found");
    const row = data as { id: string; status: RepairWorkOrderStatus; version: number };
    if (row.status === "completed") return { id: row.id, status: row.status, version: row.version, completed: false };
    last = await act(admin, orgId, { runId }, id, row.version, "completed", {});
    if (!isRepairWorkOrderRefusal(last)) return { ...last, completed: true };
    if (last.code !== "conflict") return last;
  }
  return last;
}
