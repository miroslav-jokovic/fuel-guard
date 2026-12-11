import type { SupabaseClient } from "@supabase/supabase-js";
import type { BillNotReadReason, MailReadingBills } from "@silvicom/shared";

/**
 * Settings › Mail reading's repair-bill lines (lane M step (4); MAIN's Q1/Q2 rulings, 2026-12-09): how many bills
 * wait in `mail_attachment_inbox`, and the bills nobody will read unless a person does — a row the mover gave up on
 * after ten failures (0771 `given_up_at`) and a file the gateway skipped after three timed-out stores (0771
 * `mail_attachment_timeouts.skipped_at`). Each shows its mailbox, received time, file name and reason in words, and
 * stays until the 30-day retention purge. Nothing goes to Follow-ups: there is no unit or bill to act on yet.
 * Every read names the org (the service role bypasses RLS).
 */
const LIST_MAX = 50;

/**
 * The mover's failure text (`billInboxMover.ts`: "read: …", "intake: <code>", "open: …") in the page's words.
 * Exported for its test; the texts are the mover's own, so a new one falls to "other" rather than to a wrong word.
 */
export function reasonOfFailure(lastError: string | null): BillNotReadReason {
  const e = lastError ?? "";
  if (e.startsWith("read:") || e.startsWith("intake: the SHA-256")) return "damaged";
  if (e.startsWith("intake: too_large")) return "too_large";
  if (e.startsWith("intake:")) return "reader_refused";
  if (e.startsWith("open:")) return "worker_refused";
  return "other";
}

type Item = MailReadingBills["notRead"][number];

export async function readBillInboxStatus(admin: SupabaseClient, orgId: string): Promise<MailReadingBills> {
  const [waiting, givenUp, skipped] = await Promise.all([
    admin.from("mail_attachment_inbox").select("id", { count: "exact", head: true }).eq("org_id", orgId).is("given_up_at", null),
    admin.from("mail_attachment_inbox").select("mailbox, received_at, file_name, last_error")
      .eq("org_id", orgId).not("given_up_at", "is", null).order("received_at", { ascending: false }).limit(LIST_MAX),
    admin.from("mail_attachment_timeouts").select("mailbox, received_at, file_name")
      .eq("org_id", orgId).not("skipped_at", "is", null).order("received_at", { ascending: false }).limit(LIST_MAX),
  ]);
  for (const r of [waiting, givenUp, skipped]) if (r.error) throw new Error(r.error.message);
  const items: Item[] = [
    ...((givenUp.data ?? []) as { mailbox: string; received_at: string; file_name: string | null; last_error: string | null }[])
      .map((r) => ({ mailbox: r.mailbox, receivedAt: r.received_at, fileName: r.file_name, reason: reasonOfFailure(r.last_error) })),
    ...((skipped.data ?? []) as { mailbox: string; received_at: string; file_name: string | null }[])
      .map((r) => ({ mailbox: r.mailbox, receivedAt: r.received_at, fileName: r.file_name, reason: "store_timed_out" as const })),
  ];
  items.sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt));
  return { waiting: waiting.count ?? 0, notRead: items.slice(0, LIST_MAX) };
}
