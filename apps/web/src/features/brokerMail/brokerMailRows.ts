import type { BadgeTone } from "@/lib/badges";
import { BROKER_MAIL_REASON_LABELS, formatDisplayDateTime, matchesRecordSearch, type BrokerMailRow, type MailReadingAdded } from "@silvicom/shared";

/**
 * Pure helpers for the Broker mail page (BROKER-MAIL-READER-PLAN P2), kept out of the component so the
 * rules are tested without mounting it.
 */

/** Whole minutes since the email arrived, never negative (a clock a minute ahead is not "in the future"). */
export function waitedMinutes(receivedAt: string, nowMs: number): number {
  const at = Date.parse(receivedAt);
  return Number.isFinite(at) ? Math.max(0, Math.floor((nowMs - at) / 60_000)) : 0;
}

/** "4 min", "1 h 05 min", "2 d 3 h" — how long a broker has waited, as a dispatcher says it. */
export function waitLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  if (h < 24) return `${h} h ${String(minutes % 60).padStart(2, "0")} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

/**
 * The wait's colour against the company's answer-by time (Settings › Broker mail): neutral while there
 * is time, warning in its last five minutes, danger past it — the mockup's green / amber / red dot, as
 * a badge from the one badge vocabulary.
 */
export function waitTone(minutes: number, answerWithin: number): BadgeTone {
  if (minutes >= answerWithin) return "danger";
  if (minutes >= answerWithin - 5) return "warning";
  return "neutral";
}

/** Why a row in "Needs a load" has none: no reference matched, or one matched several loads. */
export function matchNote(row: Pick<BrokerMailRow, "matchState" | "matchedRefs">): string {
  if (row.matchState === "several") return row.matchedRefs.length ? `${row.matchedRefs.join(", ")} fits more than one load` : "Fits more than one load";
  if (row.matchState === "none") return "No load has this reference";
  return "No load reference found";
}

/** Who answered, for the Answered queue — or how the owner closed it (0656). */
export function answeredBy(row: Pick<BrokerMailRow, "threadState">, seesAll: boolean): string {
  if (row.threadState === "answered_by_colleague") return "A colleague replied";
  if (row.threadState === "closed_by_phone") return "Handled by phone";
  if (row.threadState === "closed_not_for_us") return "Not for us";
  return seesAll ? "The dispatcher replied" : "You replied";
}

/**
 * Search over what a dispatcher would type: sender, subject, load reference — by the shared search rule,
 * `matchesRecordSearch` (small-screen page audit 2026-11-28).
 */
export function matchesBrokerMailSearch(row: BrokerMailRow, term: string): boolean {
  return matchesRecordSearch(term, { names: [row.fromAddress, row.subject, row.ownerName], ids: [row.load?.ref, ...row.matchedRefs] });
}


/**
 * A mailbox off the owner's approved list (0741, D-BMR16) — the same words and tone whether it is a dispatcher's
 * or one an admin added (audit M#11, 2026-12-09: the two lists said "Not approved" in warning and "Not read" in
 * caution for one cause). Warning, because it is the drift alarm: a mailbox the office expects read, and is not.
 * Only the owner adds to that list (`db-login.sh approve`), never this page.
 */
export const NOT_APPROVED_STATUS: Readonly<{ tone: BadgeTone; text: string; hint: string }> = {
  tone: "warning",
  text: "Not approved",
  hint: `${BROKER_MAIL_REASON_LABELS.not_approved}. Only the owner can approve it.`,
};

/** An added mailbox's state in the words an admin acts on (Settings › Mail reading's second list, RW-M2). */
export function addedMailboxStatus(m: MailReadingAdded): { tone: BadgeTone; text: string; hint: string | null } {
  if (m.notApproved) return { ...NOT_APPROVED_STATUS };
  if (m.readFor.length === 0) return { tone: "caution", text: "Not read", hint: "Broker mail needs its owner, who is no longer an active member." };
  if (m.state === "connected") return { tone: "success", text: "Read", hint: m.lastReadAt ? `last read ${formatDisplayDateTime(m.lastReadAt)}` : null };
  if (m.state === "not_connected") return { tone: "caution", text: "Not connected", hint: `Ask IT to add ${m.mailbox} to the mail group.` };
  if (m.state === "over_quota") return { tone: "warning", text: "Mailbox full", hint: "Outlook refuses new reads until the mailbox has room." };
  return { tone: "neutral", text: "Not read yet", hint: "Read on the next run after mail reading is switched on." };
}
