import type { SupabaseClient } from "@supabase/supabase-js";
import type { AlertKey } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { sendEmail } from "../../lib/mailer.js";

/**
 * One composed email on an alert's route, through the same delivery ledger every routed email uses
 * (`queue_notification_delivery`, 0598) — for a sender whose email is a DOCUMENT rather than a list of
 * event lines: the operations briefing (OPERATIONS-ORCHESTRATOR-PLAN ORC-R1).
 *
 * `sendAlerts`' `emailOne` builds its body from the lines it claimed, which is right for "3 drivers are
 * overdue" and wrong for a briefing, whose body is one person's figures and prose. Everything else is the
 * same and is deliberately not re-invented: the ledger claims `email:<key>` for the person, so a repeat
 * of the same key sends nothing (the briefing scheduler ticks hourly from 07:00); the row records the
 * outcome; the Settings page counts it. `item` may carry more than `{key, line}` — the RPC stores each
 * claimed item whole — and that is where the briefing keeps what it sent (`briefingsContract.ts`).
 *
 * Every query filters on `org_id`: the service role bypasses RLS.
 */

export type RoutedEmailOutcome = "sent" | "already_sent" | "failed";

export interface RoutedEmail {
  /** The ledger item: `key` is claimed once per person; `line` names it on the Settings page. */
  item: { key: string; line: string } & Record<string, unknown>;
  /** The delivery row's title (≤ 200). */
  title: string;
  subject: string;
  text: string;
  html: string;
}

export async function emailOnRoute(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  alert: AlertKey,
  recipient: { userId: string; email: string },
  email: RoutedEmail,
): Promise<RoutedEmailOutcome> {
  const { data: deliveryId, error } = await admin.rpc("queue_notification_delivery", {
    p_org: orgId,
    p_user: recipient.userId,
    p_alert: alert,
    p_channel: "email",
    p_destination: recipient.email,
    p_title: email.title.slice(0, 200),
    p_items: [email.item],
    p_not_before: null,
  });
  if (error) throw new Error(`queue_notification_delivery: ${error.message}`);
  // Null: this key already went to this person by email.
  if (!deliveryId) return "already_sent";

  const sent = await sendEmail(env, { to: [recipient.email], subject: email.subject.slice(0, 200), text: email.text, html: email.html });
  const { error: writeError } = await admin
    .from("notification_deliveries")
    .update(sent.ok ? { status: "sent", sent_at: new Date().toISOString(), attempts: 1 } : { status: "failed", attempts: 1, last_error: (sent.detail ?? "send failed").slice(0, 500) })
    .eq("org_id", orgId)
    .eq("id", deliveryId);
  if (writeError) console.error(`[routed-email] org ${orgId}: could not record the email's outcome: ${writeError.message}`);
  return sent.ok ? "sent" : "failed";
}

export interface OwnDeliveryRow {
  id: string;
  alert: string;
  title: string;
  items: unknown;
  status: "queued" | "sent" | "failed" | "skipped";
  sent_at: string | null;
  created_at: string;
}

const COLUMNS = "id, alert, title, items, status, sent_at, created_at";

/** The caller's OWN emails on these alerts, newest first — never anybody else's (the `user_id` filter). */
export async function readOwnDeliveries(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  alerts: readonly string[],
  limit: number,
): Promise<OwnDeliveryRow[]> {
  const { data, error } = await admin
    .from("notification_deliveries")
    .select(COLUMNS)
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .eq("channel", "email")
    .in("alert", [...alerts])
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`notification_deliveries: ${error.message}`);
  return (data ?? []) as OwnDeliveryRow[];
}

/** One of the caller's own emails on these alerts, or null — somebody else's answers as missing. */
export async function readOwnDelivery(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  alerts: readonly string[],
  id: string,
): Promise<OwnDeliveryRow | null> {
  const { data, error } = await admin
    .from("notification_deliveries")
    .select(COLUMNS)
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .eq("channel", "email")
    .in("alert", [...alerts])
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`notification_deliveries: ${error.message}`);
  return (data as OwnDeliveryRow | null) ?? null;
}
