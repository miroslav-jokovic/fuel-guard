import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordCommunication } from "./communications.js";

/**
 * The existing senders' one-line doors into the communication ledger (OPERATIONS-ORCHESTRATOR-PLAN
 * D-ORC17, ORC-M3). Each transport keeps its own table and retries; after it has sent (or failed), it
 * calls ONE of these, so "every message to driver 4411, any channel" is one query on `communications`.
 *
 * ── What the ledger must never keep ──────────────────────────────────────────────────────────────
 * The ledger is append-only and pinned in RETENTION_FORBIDDEN, so whatever it stores, it stores forever.
 * Two things our messages carry must therefore never reach it:
 *   · **Bearer links.** An application, signing, documents or training link IS the credential
 *     (`/apply/<token>`); the audit log already refuses tokens for the same reason ("never the token or its
 *     hash"). `redactLinks` keeps the site and drops the rest, so the row says a link was sent, not which.
 *   · **Codes.** An unlock code or a phone-confirmation code is a secret for minutes; its sender passes
 *     `secret`, and the row records that a code was sent, with no body.
 * Failure policy is `recordCommunication`'s default: the message already left, so a ledger error logs and
 * never fails the send.
 */

/** `https://app.example.com/apply/abc…?x=1` → `https://app.example.com/[link]`. A bare site is kept. */
export function redactLinks(text: string): string {
  return text.replace(/https?:\/\/[^\s<>"')\]]+/gi, (url) => {
    try {
      const u = new URL(url);
      return u.pathname.replace(/\/+$/, "") === "" && !u.search && !u.hash ? url : `${u.origin}/[link]`;
    } catch {
      return "[link]";
    }
  });
}

const ledgerBody = (body: string, secret: string | undefined) => (secret ? `[${secret} — not kept]` : redactLinks(body));

/** Last ten digits — how a stored phone in any format compares to the E.164 number a text went to. */
const tenDigits = (p: string) => p.replace(/\D/g, "").slice(-10);

/**
 * The org's one driver whose phone is this number, or null when none or several match. Used only when a
 * sender does not know who it texted (the driver-operations line is keyed by number, D-TR19). Several
 * matches stay unattributed rather than guessed: a message on the wrong driver's history is worse than one
 * recorded against the number alone.
 */
export async function driverForPhone(admin: SupabaseClient, orgId: string, phone: string): Promise<string | null> {
  const digits = tenDigits(phone);
  if (digits.length !== 10) return null;
  const { data, error } = await admin.from("drivers").select("id, phone")
    .eq("org_id", orgId).ilike("phone", `%${digits.slice(-4)}%`).limit(50);
  if (error) return null;
  const hits = ((data ?? []) as Array<{ id: string; phone: string | null }>).filter((d) => d.phone && tenDigits(d.phone) === digits);
  return hits.length === 1 ? hits[0]!.id : null;
}

export interface SmsSendRecord {
  orgId: string;
  to: string;
  body: string;
  ok: boolean;
  messageId?: string | null;
  /** Who it went to. Omit both for a number-keyed line: the driver is looked up by phone. */
  driverId?: string | null;
  /** An office login (an alert text). */
  userId?: string | null;
  /** The sender's own row, e.g. `sms_outbox:<id>:<attempt>`; else Telnyx's id; else a fresh key. */
  sourceKey?: string;
  templateKey?: string | null;
  /** Names what a secret body was ("unlock code"); the body is then not kept. */
  secret?: string;
  /** Who wrote it: a person's id, the job (`system`), or a playbook (`policy`, ORC-M2). */
  authorKind?: "user" | "system" | "policy";
  authorRef?: string | null;
  /** The orchestrator's case, run and action (ORC-M2); null for every other sender. */
  caseId?: string | null;
  runId?: string | null;
  actionId?: string | null;
  /** Telnyx did not answer: recorded `queued`, not `failed` — it may have gone (D-ORC15). */
  uncertain?: boolean;
}

export async function recordSmsSend(admin: SupabaseClient, r: SmsSendRecord): Promise<string | null> {
  const driverId = r.driverId ?? (r.userId ? null : await driverForPhone(admin, r.orgId, r.to));
  const counterpart = driverId
    ? { counterpartKind: "driver" as const, driverId }
    : r.userId
      ? { counterpartKind: "user" as const, counterpartId: r.userId }
      : { counterpartKind: "address" as const };
  return recordCommunication(admin, {
    orgId: r.orgId, channel: "sms", direction: "outbound", ...counterpart, counterpartAddress: r.to,
    templateKey: r.templateKey ?? null, body: ledgerBody(r.body, r.secret),
    caseId: r.caseId ?? null, runId: r.runId ?? null, actionId: r.actionId ?? null,
    provider: "telnyx", providerMessageId: r.messageId ?? null,
    dedupKey: r.sourceKey ?? (r.messageId ? `telnyx:${r.messageId}` : `sms:${randomUUID()}`),
    authorKind: r.authorKind ?? "system", authorRef: r.authorRef ?? null,
    firstEvent: r.ok ? "sent" : r.uncertain ? "queued" : "failed",
  });
}

export interface EmailSendRecord {
  orgId: string;
  driverId: string;
  to: string;
  subject: string;
  text: string;
  ok: boolean;
  templateKey?: string | null;
  secret?: string;
}

/** A mail to an applicant or driver (Brevo). Office mail is not a communication with a person outside. */
export async function recordEmailSend(admin: SupabaseClient, r: EmailSendRecord): Promise<string | null> {
  return recordCommunication(admin, {
    orgId: r.orgId, channel: "email", direction: "outbound", counterpartKind: "driver", driverId: r.driverId,
    counterpartAddress: r.to, templateKey: r.templateKey ?? null,
    subject: redactLinks(r.subject).slice(0, 300), body: ledgerBody(r.text, r.secret).slice(0, 20_000),
    provider: "brevo", dedupKey: `email:${randomUUID()}`, authorKind: "system", firstEvent: r.ok ? "sent" : "failed",
  });
}

export interface PushAttempt {
  id: string;
  org_id: string;
  audience_user_id: string;
  title: string;
  body: string | null;
  category: string;
}

/**
 * The pushes `deliverPending` just attempted, recorded for the ones whose audience is a DRIVER's login —
 * an office user's push is their own screen, not a communication with somebody outside (D-ORC17). One row
 * per notification, not per device: `ok` = at least one device's ticket came back ok.
 */
export async function recordPushAttempts(admin: SupabaseClient, attempts: readonly PushAttempt[], okIds: ReadonlySet<string>): Promise<void> {
  if (attempts.length === 0) return;
  const users = [...new Set(attempts.map((a) => a.audience_user_id))];
  const orgs = [...new Set(attempts.map((a) => a.org_id))];
  const { data, error } = await admin.from("drivers").select("id, org_id, user_id").in("org_id", orgs).in("user_id", users);
  if (error) {
    console.error(`[communications] push drivers read failed: ${error.message}`);
    return;
  }
  const driverOf = new Map(((data ?? []) as Array<{ id: string; org_id: string; user_id: string }>).map((d) => [`${d.org_id}|${d.user_id}`, d.id]));
  for (const a of attempts) {
    const driverId = driverOf.get(`${a.org_id}|${a.audience_user_id}`);
    if (!driverId) continue;
    await recordCommunication(admin, {
      orgId: a.org_id, channel: "push", direction: "outbound", counterpartKind: "driver", driverId,
      templateKey: a.category, subject: redactLinks(a.title).slice(0, 300), body: redactLinks(a.body ?? ""),
      provider: "expo", dedupKey: `notification_events:${a.id}`, authorKind: "system",
      firstEvent: okIds.has(a.id) ? "sent" : "failed",
    });
  }
}
