import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Every org the mail gateway reads at least one mailbox for `repair_bills` (REPAIR-WORKER-PLAN D-RW48, D-RW54).
 * Two schedules iterate it, one org at a time: lane B's bill detector and this module's `moveBillInbox`.
 *
 * Answered by the list's OWN derivation, not restated: 0741's `mailgw_mailbox_list(p_org)` is what the gateway's
 * cycle reads, and it already leaves out an added mailbox that is off a company domain, off the owner's approved
 * list while that list is in force (0741, D-BMR16), or has no purpose left. So an org whose only bills mailbox is
 * not approved is not here — the gateway reads no bill for it, and a schedule that ran for it would find nothing.
 *
 * Which orgs to ask: only an admin's ADDED row can carry `repair_bills` (a derived dispatcher row is `broker_mail`
 * by construction in that same function), so the candidates are the orgs with an added row naming that purpose.
 * That one read spans orgs on purpose — it is the "which orgs" question, as `orgsWithFleetpal` is — and every
 * answer after it names its org. An error throws: a schedule that silently saw "no orgs" would look healthy.
 */
export async function orgsWithRepairBillMailbox(admin: SupabaseClient): Promise<string[]> {
  const cand = await admin.from("mail_gateway_list").select("org_id").eq("kind", "added").contains("purposes", ["repair_bills"]);
  if (cand.error) throw new Error(cand.error.message);
  const orgIds = [...new Set(((cand.data ?? []) as { org_id: string }[]).map((r) => r.org_id))].sort();
  const out: string[] = [];
  for (const orgId of orgIds) {
    const { data, error } = await admin.rpc("mailgw_mailbox_list", { p_org: orgId });
    if (error) throw new Error(error.message);
    if (((data ?? []) as { purposes: string[] | null }[]).some((m) => (m.purposes ?? []).includes("repair_bills"))) out.push(orgId);
  }
  return out;
}
