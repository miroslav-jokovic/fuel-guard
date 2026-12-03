import type { SupabaseClient } from "@supabase/supabase-js";
import { onCallCodeNumber, onCallMembers, onCallTextGaps, type MyAlertContact, type OnCallContact, type OnCallTextGap } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { writeAudit } from "../../lib/audit.js";
import { isAlertContactRefusal, startAlertPhone, type AlertContactRefusal } from "./alertContacts.js";
import { readDirectory, type Directory } from "./alertRouting.js";

/**
 * Q-ORC21 (ruled 2026-12-03 (a); OPERATIONS-ORCHESTRATOR-PLAN): the on-call text stays confirmed numbers
 * only, and the gap is named, not hidden.
 *
 *  · `readOnCallTextGaps` — every on-call person without a confirmed, unstopped number, for Settings ›
 *    Notifications' urgent follow-up card and the daily briefing. The rule is the shared `onCallTextGaps`.
 *  · `sendOnCallCode` — Settings' one click: the EXISTING confirmation flow (`startAlertPhone`, D-HT17), sent
 *    for the person to the number already on file — their own unconfirmed row's, else their roster row's.
 *    The code is still theirs to type back on their own My alerts, with the consent words beside it, so
 *    nobody is texted an alert at a number they did not prove (0598). Never for somebody who replied STOP.
 *
 * Every query filters on `org_id`: the service role bypasses RLS.
 */

/** The phone on a member's own roster row, by user id — roster's reader, handed in by the composition root. */
export type RosterPhones = (admin: SupabaseClient, orgId: string, userIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;

const NO_ROSTER: RosterPhones = async () => new Map();

/** Every `notification_contacts` row of the carrier, by user: a carrier's office is tens of rows. */
export async function readContacts(admin: SupabaseClient, orgId: string): Promise<Map<string, OnCallContact>> {
  const { data, error } = await admin.from("notification_contacts").select("user_id, phone, verified_at, stopped_at").eq("org_id", orgId);
  if (error) throw new Error(`notification_contacts: ${error.message}`);
  const rows = (data ?? []) as { user_id: string; phone: string; verified_at: string | null; stopped_at: string | null }[];
  return new Map(rows.map((r) => [r.user_id, { phone: r.phone, verified: r.verified_at !== null, stopped: r.stopped_at !== null }]));
}

/** Who has a confirmed number they have not stopped: the people a Text switch actually reaches. */
export const textReadyOf = (contacts: ReadonlyMap<string, OnCallContact>): Set<string> =>
  new Set([...contacts].filter(([, c]) => c.verified && !c.stopped).map(([userId]) => userId));

export async function readOnCallTextGaps(
  admin: SupabaseClient,
  orgId: string,
  given: { directory?: Directory; contacts?: ReadonlyMap<string, OnCallContact>; rosterPhones?: RosterPhones } = {},
): Promise<OnCallTextGap[]> {
  const [directory, contacts] = await Promise.all([given.directory ?? readDirectory(admin, orgId), given.contacts ?? readContacts(admin, orgId)]);
  const onCall = onCallMembers(directory.members).map((m) => m.userId);
  const roster = onCall.length > 0 ? await (given.rosterPhones ?? NO_ROSTER)(admin, orgId, onCall) : new Map<string, string>();
  return onCallTextGaps(directory.members, contacts, roster, directory.nameOf);
}

export type OnCallCodeRefusal = AlertContactRefusal | { code: "not_on_call" | "confirmed" | "stopped" | "no_number"; message: string };
export const isOnCallCodeRefusal = (v: MyAlertContact | OnCallCodeRefusal): v is OnCallCodeRefusal => !("state" in v);

/**
 * Send the person a confirmation code at the number on file. Refused, in words for the page, for somebody
 * who is not on call, who already has a confirmed number, who replied STOP, or who has no number on file.
 * Audited as the office's act; the person's own confirmation is audited when they type the code.
 */
export async function sendOnCallCode(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  actorId: string,
  userId: string,
  rosterPhones: RosterPhones,
  now: Date,
): Promise<MyAlertContact | OnCallCodeRefusal> {
  const [directory, contacts] = await Promise.all([readDirectory(admin, orgId), readContacts(admin, orgId)]);
  if (!onCallMembers(directory.members).some((m) => m.userId === userId)) return { code: "not_on_call", message: "That person is not on call for urgent follow-ups." };
  const contact = contacts.get(userId);
  if (contact?.stopped) return { code: "stopped", message: "They replied STOP or turned texts off. Only they can turn them on again, under My alerts." };
  if (contact?.verified) return { code: "confirmed", message: "They already have a confirmed number." };
  const phone = onCallCodeNumber(contact, (await rosterPhones(admin, orgId, [userId])).get(userId));
  if (!phone) return { code: "no_number", message: "There is no number on file for them. They add one under My alerts." };

  const out = await startAlertPhone(admin, env, orgId, userId, phone, now);
  if (!isAlertContactRefusal(out)) {
    await writeAudit(admin, { orgId, actorId, action: "alerts.code_sent_for_member", entity: "notification_contacts", entityId: userId, meta: { last4: out.last4, for: "follow_up_urgent" } });
  }
  return out;
}
