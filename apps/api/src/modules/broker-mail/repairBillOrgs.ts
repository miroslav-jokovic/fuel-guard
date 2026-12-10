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

/**
 * Every org with at least one bill still waiting in `mail_attachment_inbox` (REPAIR-WORKER-PLAN audit M#3, MAIN's
 * Q1 ruling 2026-12-09). A bill that arrived before its mailbox was removed is still a bill: when thomas@ was an
 * org's only bills mailbox, removing him drops the org from `orgsWithRepairBillMailbox`, and without this list its
 * stored rows (up to 25 MB each) would sit in the inbox for ever, read by nobody.
 *
 * The inbox has no distinct-org read through PostgREST and a plain `select org_id` is capped at 1,000 rows — one
 * org's backlog could hide every org after it. So it walks the `(org_id, recorded_at)` index one org at a time:
 * "the first org above the last one found", one row per read, as many reads as orgs with rows plus one. The same
 * "which orgs" cross-org read `orgsWithFleetpal` makes; every read after it names its org. An error throws.
 */
export async function orgsWithBillInboxRows(admin: SupabaseClient): Promise<string[]> {
  const out: string[] = [];
  for (;;) {
    let q = admin.from("mail_attachment_inbox").select("org_id").order("org_id", { ascending: true }).limit(1);
    const last = out.at(-1);
    if (last) q = q.gt("org_id", last);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    const next = ((data ?? []) as { org_id: string }[])[0]?.org_id;
    if (!next || next === last) return out;
    out.push(next);
  }
}

/**
 * The bill mover's candidate orgs (MAIN's Q1 ruling, 2026-12-09): the orgs the gateway reads a bills mailbox for,
 * UNION the orgs with bills still in the inbox — so a bill stored before its mailbox was removed is still moved.
 * Only the mover takes the union; the bills detector keeps `orgsWithRepairBillMailbox`. The worker-off test is the
 * caller's (`repairBillOrgsOn`), applied to every org here alike: an org switched off keeps its rows untouched.
 */
export async function billMoverOrgs(admin: SupabaseClient): Promise<string[]> {
  const [listed, waiting] = await Promise.all([orgsWithRepairBillMailbox(admin), orgsWithBillInboxRows(admin)]);
  return [...new Set([...listed, ...waiting])].sort();
}
