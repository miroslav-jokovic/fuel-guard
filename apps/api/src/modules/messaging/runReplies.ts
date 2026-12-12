// RW-R5 slice 2 (MAIN ruling D-RW85): what a code-rule playbook that asks a driver a question needs to read back —
// when ITS text went, and the driver's first answer to it. The ledger already ties an answer to our text (ORC-M2:
// `recordDriverLineInbound` writes the reply with `in_reply_to` and a `replied` event on ours, which also wakes the run,
// ORC-W2); this is the read of that tie for one run and one template.
//
// A text whose send FAILED (a `failed` event: the provider refused it, or nothing went) was not asked, so it is not
// "sent": the run is then not left waiting a day for an answer to a question nobody received. An `uncertain` send is
// not failed — it may have gone (D-ORC15) — and counts as sent.
//
// Service-role reads bypass RLS: every query names its org.
import type { SupabaseClient } from "@supabase/supabase-js";

export interface RunTextReply {
  /** When the run's text was recorded; null = the run has sent none (or only failed ones). */
  sentAt: string | null;
  /** The first answer to it, oldest first; null = none yet. */
  reply: { body: string; at: string } | null;
}

export async function readRunTextReply(admin: SupabaseClient, orgId: string, runId: string, templateKey: string): Promise<RunTextReply> {
  const sent = await admin
    .from("communications")
    .select("id, occurred_at")
    .eq("org_id", orgId)
    .eq("run_id", runId)
    .eq("direction", "outbound")
    .eq("template_key", templateKey)
    .order("occurred_at", { ascending: true });
  if (sent.error) throw new Error(`communications (run texts) could not be read: ${sent.error.message}`);
  const texts = (sent.data ?? []) as Array<{ id: string; occurred_at: string }>;
  if (texts.length === 0) return { sentAt: null, reply: null };

  const failedRead = await admin.from("communication_events").select("communication_id").eq("org_id", orgId).in("communication_id", texts.map((t) => t.id)).eq("kind", "failed");
  if (failedRead.error) throw new Error(`communication_events (failed sends) could not be read: ${failedRead.error.message}`);
  const failed = new Set(((failedRead.data ?? []) as Array<{ communication_id: string }>).map((e) => e.communication_id));
  const asked = texts.filter((t) => !failed.has(t.id));
  if (asked.length === 0) return { sentAt: null, reply: null };

  const replies = await admin
    .from("communications")
    .select("body, occurred_at")
    .eq("org_id", orgId)
    .eq("direction", "inbound")
    .in("in_reply_to", asked.map((t) => t.id))
    .order("occurred_at", { ascending: true })
    .limit(1);
  if (replies.error) throw new Error(`communications (replies) could not be read: ${replies.error.message}`);
  const first = ((replies.data ?? []) as Array<{ body: string; occurred_at: string }>)[0];
  return { sentAt: asked[0]!.occurred_at, reply: first ? { body: first.body, at: first.occurred_at } : null };
}
