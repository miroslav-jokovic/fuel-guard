import { z } from "zod";
import { alertMemberCanReceive, type AlertMember } from "./alertRouting.js";
import { followUpOnCallDoor } from "./followUpDesks.js";
import { normalisePhone } from "./smsConsentContract.js";

/**
 * Who is on call and cannot be texted (OPERATIONS-ORCHESTRATOR-PLAN Q-ORC21, ruled 2026-12-03 (a);
 * orchestrator-log 2026-12-03-rulings-q16-q23.md).
 *
 * The urgent follow-up text reaches only a number its owner confirmed and has not stopped
 * (`notification_contacts`, 0598; D-NR5). The ruling keeps that and turns the silent gap into a named one:
 * Settings › Notifications and the daily briefing list every on-call person without such a number, until
 * each confirms. Nothing here texts anybody.
 *
 * ── WHO IS ON CALL ───────────────────────────────────────────────────────────────────────────────────
 * Whoever comes in through the urgent alert's on-call door (`followUpOnCallDoor`: Q-ORC12's roles on the
 * on-call desk), asked with `alertMemberCanReceive` — the sender's own question, on the carrier's own
 * Permissions page. Never a list of people written here.
 *
 * ── WHY EACH IS LISTED ───────────────────────────────────────────────────────────────────────────────
 * - `stopped`: they replied STOP, or switched texts off. Only they can undo that, so the office is never
 *   offered a code for them: a STOP is the one answer the office may not overrule.
 * - `not_confirmed`: a number is on their row, but the code was never typed back.
 * - `no_number`: no row at all. The roster's phone (`drivers.phone` of their own driver row), when there is
 *   one, is the number a code may be sent to; it is never texted an alert.
 */
export const ON_CALL_TEXT_GAP_REASONS = ["no_number", "not_confirmed", "stopped"] as const;
export type OnCallTextGapReason = (typeof ON_CALL_TEXT_GAP_REASONS)[number];

export const onCallTextGapSchema = z.object({
  userId: z.string(),
  name: z.string(),
  role: z.string(),
  reason: z.enum(ON_CALL_TEXT_GAP_REASONS),
  /** The last four digits of the number a confirmation code would go to; null when there is none to use. */
  codeTo: z.string().nullable(),
});
export type OnCallTextGap = z.infer<typeof onCallTextGapSchema>;

/** One person's `notification_contacts` row, as far as this question needs it. */
export interface OnCallContact {
  phone: string;
  verified: boolean;
  stopped: boolean;
}

/** The members who are on call: in through the urgent alert's on-call door. */
export const onCallMembers = <M extends AlertMember>(members: readonly M[]): M[] => members.filter((m) => alertMemberCanReceive(m, followUpOnCallDoor()));

/**
 * Where a confirmation code for one person would go: their unconfirmed row's number, else the roster's, as
 * a textable US number. Never for a STOP. Null when there is nothing to send a code to.
 */
export function onCallCodeNumber(contact: OnCallContact | undefined, rosterPhone: string | null | undefined): string | null {
  if (contact?.stopped) return null;
  return normalisePhone(contact?.phone) ?? normalisePhone(rosterPhone);
}

/**
 * Every on-call member without a confirmed, unstopped number, by name. `contacts` and `rosterPhones` are
 * keyed by user id; a member with a confirmed number that is not stopped is not listed.
 */
export function onCallTextGaps(
  members: readonly AlertMember[],
  contacts: ReadonlyMap<string, OnCallContact>,
  rosterPhones: ReadonlyMap<string, string>,
  nameOf: ReadonlyMap<string, string>,
): OnCallTextGap[] {
  return onCallMembers(members)
    .flatMap((m) => {
      const c = contacts.get(m.userId);
      if (c?.verified && !c.stopped) return [];
      const reason: OnCallTextGapReason = c?.stopped ? "stopped" : c ? "not_confirmed" : "no_number";
      const to = onCallCodeNumber(c, rosterPhones.get(m.userId));
      return [{ userId: m.userId, name: nameOf.get(m.userId) ?? "Unnamed member", role: m.role, reason, codeTo: to ? to.slice(-4) : null }];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
