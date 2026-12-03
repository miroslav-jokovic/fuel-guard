import type { SupabaseClient } from "@supabase/supabase-js";
import { isDriverAppLive, type DriverMessageReadState } from "@silvicom/shared";
import { lastAppCheckIns } from "./notify.js";

/**
 * Two facts a playbook needs to choose a driver's channel (D-ORC18), read from our own tables and exported
 * for lane P (ORC-M4; asked for in orchestrator-log/2026-12-03-ORC-P2.md):
 *   · `driverAppLive` — does the driver have a live app (a device checked in within DRIVER_APP_LIVE_DAYS)?
 *     The rule is `isDriverAppLive` (shared), the same one `messaging.message_driver` refuses on, so a
 *     playbook never plans an app message the action would then refuse, nor the other way round.
 *   · `messageReadState` — has the driver read the app message we sent? From the READ MARKER the driver app
 *     moves (`thread_participants.last_read_at`, `markThreadRead`), not from the ledger's `read` event, which
 *     the settle tier copies from the same marker up to two minutes later. The unread → SMS fallback
 *     (`nextDriverChannel`'s `appMessage.read`) asks the source, not the copy.
 *
 * Every query is org-scoped: the API reads with the service role, which bypasses RLS.
 */

const CHUNK = 200;

async function inChunks<T>(ids: readonly string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += CHUNK) out.push(...(await read(unique.slice(i, i + CHUNK))));
  return out;
}

/** Each asked driver → whether their app is live now. A driver not in this org, or with no login, is not. */
export async function driverAppLive(admin: SupabaseClient, orgId: string, driverIds: readonly string[], now: Date): Promise<Map<string, boolean>> {
  const rows = await inChunks(driverIds, async (chunk) => {
    const { data, error } = await admin.from("drivers").select("id, user_id").eq("org_id", orgId).in("id", chunk);
    if (error) throw new Error(`drivers: ${error.message}`);
    return (data ?? []) as Array<{ id: string; user_id: string | null }>;
  });
  const logins = rows.filter((r): r is { id: string; user_id: string } => !!r.user_id);
  const seen = logins.length > 0 ? await lastAppCheckIns(admin, orgId, logins.map((r) => r.user_id)) : new Map<string, string>();
  const userOf = new Map(logins.map((r) => [r.id, r.user_id]));
  return new Map(driverIds.map((id) => {
    const user = userOf.get(id);
    return [id, user ? isDriverAppLive(seen.get(user), now) : false];
  }));
}

/**
 * Each posted app message → its read state, by the driver's read marker in its thread. The ids are the
 * `messages.id` the action posted (`messageId` on `messaging.message_driver`, the ledger's provider id). A
 * message not found in this org is absent from the map: it was not posted (or not ours), which is not
 * "unread".
 */
export async function messageReadState(admin: SupabaseClient, orgId: string, messageIds: readonly string[]): Promise<Map<string, DriverMessageReadState>> {
  const posted = await inChunks(messageIds, async (chunk) => {
    const { data, error } = await admin.from("messages").select("id, thread_id, created_at").eq("org_id", orgId).in("id", chunk);
    if (error) throw new Error(`messages: ${error.message}`);
    return (data ?? []) as Array<{ id: string; thread_id: string; created_at: string }>;
  });
  if (posted.length === 0) return new Map();
  const markers = await inChunks([...new Set(posted.map((m) => m.thread_id))], async (chunk) => {
    const { data, error } = await admin.from("thread_participants").select("thread_id, last_read_at")
      .eq("org_id", orgId).eq("role", "driver").in("thread_id", chunk);
    if (error) throw new Error(`thread_participants: ${error.message}`);
    return (data ?? []) as Array<{ thread_id: string; last_read_at: string | null }>;
  });
  // A standing driver thread has one driver; should it ever have two logins, any driver reading it counts.
  const newest = new Map<string, string>();
  for (const p of markers) {
    if (!p.last_read_at) continue;
    const prev = newest.get(p.thread_id);
    if (!prev || Date.parse(p.last_read_at) > Date.parse(prev)) newest.set(p.thread_id, p.last_read_at);
  }
  return new Map(posted.map((m) => {
    const marker = newest.get(m.thread_id) ?? null;
    const read = !!marker && Date.parse(marker) >= Date.parse(m.created_at);
    return [m.id, { postedAt: m.created_at, read, readAt: read ? marker : null }];
  }));
}
