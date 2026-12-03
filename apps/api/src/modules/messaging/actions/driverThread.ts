import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DRIVER_THREAD_KIND, officeAudience } from "../messages.js";
import { notify } from "../notify.js";

/**
 * The driver's standing thread, the one the orchestrator's messages go into (D-ORC18 amended: "a message in
 * the driver's own thread plus a push").
 *
 * ── One thread per driver, by id, not by search ──────────────────────────────────────────────────
 * The office starts threads per subject or load (`createThread`), so "the driver's thread" is not something
 * a search could find without guessing. This thread is the one that carries `message_threads.driver_id`, and
 * its id is DERIVED from org + driver: two runner ticks that both find it missing insert the same id, the
 * second collides (23505) and both go on with the same thread. A search-then-insert would make two.
 *
 * ── The audience is the same as any driver thread ────────────────────────────────────────────────
 * The driver's login plus the org's dispatch-capable users (`officeAudience`), resolved here, never by a
 * caller — the rule `messages.ts` exists for. The office sees every message the policy sent, in the thread
 * they already answer drivers in.
 */

/** A stable uuid for (org, driver)'s standing thread — v4-shaped bits so every uuid column accepts it. */
export function driverThreadId(orgId: string, driverId: string): string {
  const h = createHash("sha256").update(`driver-thread:${orgId}:${driverId}`).digest("hex");
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const ignoreDuplicate = (what: string, error: { code?: string; message: string } | null) => {
  if (error && error.code !== "23505") throw new Error(`${what}: ${error.message}`);
};

export interface PolicyPost {
  threadId: string;
  /** False when this message id was already posted — a replay. */
  posted: boolean;
  /** The push's `notification_events` row; null when the driver's mutes, quiet hours or the dedupe held it. */
  notificationId: string | null;
}

/**
 * Post a message with no human sender (`sender_user_id` null) into the driver's standing thread, then push it
 * to the driver alone. Idempotent on `messageId`: a replay posts nothing and pushes nothing.
 * THROWS on a database error — the caller decides what an unknown outcome means.
 */
export async function postPolicyMessage(
  admin: SupabaseClient,
  orgId: string,
  driver: { id: string; userId: string },
  messageId: string,
  body: string,
): Promise<PolicyPost> {
  const threadId = driverThreadId(orgId, driver.id);
  const { error: threadError } = await admin.from("message_threads")
    .insert({ id: threadId, org_id: orgId, kind: DRIVER_THREAD_KIND, driver_id: driver.id, created_by: null });
  ignoreDuplicate("message_threads", threadError);

  // Every time, not only at creation: a driver who signed in again has a new login, and office users join.
  const audience = new Map<string, "driver" | "office">((await officeAudience(admin, orgId)).map((u) => [u, "office"]));
  audience.set(driver.userId, "driver");
  const { data: present, error: readError } = await admin.from("thread_participants")
    .select("user_id").eq("org_id", orgId).eq("thread_id", threadId);
  if (readError) throw new Error(`thread_participants: ${readError.message}`);
  const have = new Set(((present ?? []) as Array<{ user_id: string }>).map((p) => p.user_id));
  const missing = [...audience.entries()].filter(([u]) => !have.has(u));
  if (missing.length > 0) {
    const { error } = await admin.from("thread_participants")
      .insert(missing.map(([user_id, role]) => ({ thread_id: threadId, org_id: orgId, user_id, role })));
    ignoreDuplicate("thread_participants", error);
  }

  const { error: messageError } = await admin.from("messages")
    .insert({ id: messageId, thread_id: threadId, org_id: orgId, sender_user_id: null, body });
  if (messageError?.code === "23505") return { threadId, posted: false, notificationId: null };
  if (messageError) throw new Error(`messages: ${messageError.message}`);

  const notificationId = await notify(admin, {
    orgId,
    userId: driver.userId,
    category: "message_received",
    title: "Dispatch",
    body: body.length > 120 ? `${body.slice(0, 119)}…` : body,
    entityType: "thread",
    entityId: threadId,
    dedupeKey: `message_received:${messageId}`,
  });
  return { threadId, posted: true, notificationId };
}
