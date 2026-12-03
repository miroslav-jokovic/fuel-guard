import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The phone on a MEMBER's own driver row (`drivers.user_id`, `drivers.phone`), by user id — the "roster
 * phone" of OPERATIONS-ORCHESTRATOR-PLAN Q-ORC21. Settings › Notifications may send a confirmation code to
 * it, so an on-call person can confirm a number in one step; nothing ever texts an ALERT to it (0598: an
 * alert reaches only a number its owner confirmed). Handed to messaging by the composition root (app.ts),
 * because `roster -> messaging` exists and the reverse edge would close a cycle.
 *
 * Org-scoped: the service role bypasses RLS. 50 ids a read: the header limit's bound on an `.in()` list.
 */
export async function readMemberRosterPhones(admin: SupabaseClient, orgId: string, userIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(userIds)];
  for (let i = 0; i < ids.length; i += 50) {
    const { data, error } = await admin.from("drivers").select("user_id, phone").eq("org_id", orgId).in("user_id", ids.slice(i, i + 50)).not("phone", "is", null);
    if (error) throw new Error(`drivers: ${error.message}`);
    for (const r of (data ?? []) as { user_id: string; phone: string }[]) out.set(r.user_id, r.phone);
  }
  return out;
}
