// RW-R5 slice 1 (lane R, orders-v 18): the 360 orders drafted for breakdown cases that reached `completed` — what closes
// a case `repaired_in_shop` (0774). Its own file in the table's module, beside lane W's reads, so neither lane edits
// the other's file. Org-scoped: the service role bypasses RLS.
import type { SupabaseClient } from "@supabase/supabase-js";

/** Per case, its newest completed order's id (by `closed_at`, which 0737 sets on completion). Empty for no ids. */
export async function readCompletedOrdersForCases(admin: SupabaseClient, orgId: string, breakdownIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (breakdownIds.length === 0) return out;
  const { data, error } = await admin
    .from("repair_work_orders")
    .select("id, breakdown_id, closed_at")
    .eq("org_id", orgId)
    .eq("status", "completed")
    .in("breakdown_id", [...breakdownIds])
    .order("closed_at", { ascending: true });
  if (error) throw new Error(`repair_work_orders read failed: ${error.message}`);
  // Ascending, so the newest completed order per case is the one left in the map.
  for (const r of (data ?? []) as Array<{ id: string; breakdown_id: string }>) out.set(r.breakdown_id, r.id);
  return out;
}
