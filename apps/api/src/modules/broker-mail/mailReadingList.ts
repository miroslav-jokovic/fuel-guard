import type { SupabaseClient } from "@supabase/supabase-js";
import type { MailGatewayPurpose, MailReadingAdded, MailReadingSet } from "@silvicom/shared";
import { readRoster } from "./brokerMailList.js";

/**
 * Settings › Mail reading's second list (REPAIR-WORKER-PLAN RW-M2, D-RW22): the mailboxes an admin ADDED to the
 * mail gateway's one list — maintenance's bills mailbox, or a shared address read for broker mail — with what the
 * gateway reads each for now and what Graph last said about it.
 *
 * Three sources, each org-filtered or taking the org itself: the admin's rows (`mail_gateway_list`, kind `added`),
 * the gateway's own list (`mailgw_mailbox_list`, 0738 — so "read for" cannot disagree with what the gateway reads),
 * and Graph's word (`mail_gateway_mailboxes`). The writes go through 0738's two doors, which check membership, the
 * company's mail domains and the owner rule, and append the list's audit (`mail_gateway_list_events`).
 *
 * 0741 (D-BMR16 WORKAROUND) gave an empty "read for" a second cause: while the owner's approved list is in force,
 * `mailgw_mailbox_list` leaves out an added mailbox that is not on it. So `notApproved` is read from the same
 * config column the list function reads (`mail_gateway_config.approved_mailboxes`, read only — the owner's
 * `db-login.sh approve` is its one writer), and the page names that cause instead of blaming a departed owner.
 */

interface AddedRow { mailbox: string; purposes: MailGatewayPurpose[]; owner_user_id: string | null }
interface ListRow { mailbox: string; purposes: MailGatewayPurpose[] }
interface StateRow { mailbox: string; state: NonNullable<MailReadingAdded["state"]>; last_read_at: string | null; unlinked_at: string | null }

export async function readAddedMailboxes(admin: SupabaseClient, orgId: string, names: ReadonlyMap<string, string | null>): Promise<MailReadingAdded[]> {
  const [addedRes, listRes, stateRes, cfgRes] = await Promise.all([
    admin.from("mail_gateway_list").select("mailbox, purposes, owner_user_id").eq("org_id", orgId).eq("kind", "added").order("mailbox"),
    admin.rpc("mailgw_mailbox_list", { p_org: orgId }),
    admin.from("mail_gateway_mailboxes").select("mailbox, state, last_read_at, unlinked_at").eq("org_id", orgId),
    admin.from("mail_gateway_config").select("approved_mailboxes").eq("org_id", orgId).limit(1),
  ]);
  for (const r of [addedRes, listRes, stateRes, cfgRes]) if (r.error) throw new Error(r.error.message);
  const approved = ((cfgRes.data ?? []) as { approved_mailboxes: string[] | null }[])[0]?.approved_mailboxes ?? null;
  const readFor = new Map(((listRes.data ?? []) as ListRow[]).map((l) => [l.mailbox, l.purposes]));
  const states = new Map(((stateRes.data ?? []) as StateRow[]).filter((s) => !s.unlinked_at).map((s) => [s.mailbox, s]));
  return ((addedRes.data ?? []) as AddedRow[]).map((a) => ({
    mailbox: a.mailbox,
    purposes: a.purposes,
    readFor: readFor.get(a.mailbox) ?? [],
    notApproved: approved !== null && !approved.includes(a.mailbox),
    ownerUserId: a.owner_user_id,
    ownerName: a.owner_user_id ? names.get(a.owner_user_id) ?? "A former member" : null,
    state: states.get(a.mailbox)?.state ?? null,
    lastReadAt: states.get(a.mailbox)?.last_read_at ?? null,
  }));
}

export type ListWrite<T> = { ok: true; value: T } | { ok: false; code: "refused" | "not_configured"; message: string };

function refused(error: { code?: string; message: string }): ListWrite<never> | null {
  // 22023 carries the database's own sentence ("… is outside our mail domains"); P0002 is "no config row".
  if (error.code === "22023") return { ok: false, code: "refused", message: error.message.replace(/^mail reading: /, "") };
  if (error.code === "P0002") return { ok: false, code: "not_configured", message: "Mail reading is not set up for this company yet." };
  return null;
}

/** Add a mailbox, or change an added one — `mail_gateway_set_mailbox`. Returns the list's previous row for the audit. */
export async function setListedMailbox(admin: SupabaseClient, orgId: string, actorId: string, next: MailReadingSet): Promise<ListWrite<{ before: AddedRow | null }>> {
  const prev = await admin.from("mail_gateway_list").select("mailbox, purposes, owner_user_id").eq("org_id", orgId).eq("mailbox", next.mailbox).eq("kind", "added").maybeSingle();
  if (prev.error) throw new Error(prev.error.message);
  const { error } = await admin.rpc("mail_gateway_set_mailbox", {
    p_org: orgId, p_actor: actorId, p_mailbox: next.mailbox, p_purposes: next.purposes, p_owner: next.ownerUserId,
  });
  if (error) { const r = refused(error); if (r) return r; throw new Error(error.message); }
  return { ok: true, value: { before: (prev.data as AddedRow | null) ?? null } };
}

/** Take an added mailbox off the list — `mail_gateway_remove_mailbox`. Only an ADDED one: dispatchers are left out on the roster. */
export async function removeListedMailbox(admin: SupabaseClient, orgId: string, actorId: string, mailbox: string): Promise<ListWrite<{ before: AddedRow }> | { ok: false; code: "not_found"; message: string }> {
  const prev = await admin.from("mail_gateway_list").select("mailbox, purposes, owner_user_id").eq("org_id", orgId).eq("mailbox", mailbox).eq("kind", "added").maybeSingle();
  if (prev.error) throw new Error(prev.error.message);
  if (!prev.data) return { ok: false, code: "not_found", message: "That mailbox is not on the list." };
  // "A dispatcher's own address" is asked of the ROSTER, whatever its reason — not of the list's `derived` flag.
  // Since 0741 a dispatcher off the owner's approved list is not `derived` (roster reason `not_approved`); asked of
  // the list, removing an addition on their address would leave a `removed` row, and the day the owner approved
  // them they would be silently left out. RW-M3 (0745) replaces both calls with one door that deletes only an addition.
  const dispatcher = (await readRoster(admin, orgId)).some((r) => r.email === mailbox);
  const door = (removed: boolean) => admin.rpc("mail_gateway_remove_mailbox", { p_org: orgId, p_actor: actorId, p_mailbox: mailbox, p_removed: removed });
  let { error } = await door(true);
  // A dispatcher's own address with a purpose added (repair bills on Ann's): 0738's door has "removed" — which would
  // stop her broker mail too — and "take the removal back", which deletes the row. Both, in turn, delete the
  // addition and leave her derived reading as it was; the list's audit shows "removed" then "restored". A cycle
  // starting between the two calls skips her mailbox for that one minute.
  if (!error && dispatcher) ({ error } = await door(false));
  if (error) { const r = refused(error); if (r) return r; throw new Error(error.message); }
  return { ok: true, value: { before: prev.data as AddedRow } };
}
