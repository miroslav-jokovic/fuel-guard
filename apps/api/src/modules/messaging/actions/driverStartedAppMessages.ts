import type { SupabaseClient } from "@supabase/supabase-js";
import { recordCommunication } from "../communications.js";
import { redactLinks } from "../communicationsSenders.js";

/**
 * A message a driver STARTS in the app (D-RW83, lane M slice 1, 2026-12-11): recorded in the communications
 * ledger as an inbound `driver_app` message with no `in_reply_to`.
 *
 * ── The gap it closes ────────────────────────────────────────────────────────────────────────────────────
 * Until now a driver's app message reached the ledger only as the REPLY to a policy message
 * (`driverMessageFacts.ts` `recordAppReply`). "Truck won't start", written in the driver's thread unprompted,
 * stayed in `messages` and nothing read it, so nothing could ever put it on a breakdown case (slice 2 / RW-R3).
 *
 * ── Why a sweep, after the settle pass, and not a write in `sendMessage` ─────────────────────────────────
 * The reply path and this one share ONE dedup key per message (`driver_app:<messages.id>`; 0694's
 * `record_communication` does nothing on a second write). Whichever writes first decides whether the row says it
 * answers our message. Run inside the settle tick, AFTER `settleDriverMessages`, the reply pass always writes first,
 * so a reply keeps its `in_reply_to`; this sweep records only what is left. A write in `sendMessage` would race the
 * tick and record replies as unprompted.
 *
 * ── Bounds ───────────────────────────────────────────────────────────────────────────────────────────────
 * The newest 1,000 messages of the last three days (the settle tier's own lookback), each org on its own. The tick
 * runs every two minutes, so older rows were seen by earlier ticks; a dead tier for three days loses the oldest,
 * and that is said here rather than hidden. Every read is org-scoped. Only a thread participant with role `driver`
 * who is the sender, and whose login is a `drivers` row, counts — the ledger's driver counterpart needs `driver_id`.
 * A soft-deleted message is skipped. The words are data (D-ORC19); links are redacted, as on the reply path.
 */

const LOOKBACK_MS = 3 * 86_400_000;
const LIMIT = 1000;
const CHUNK = 50;

export interface StartedAppMessage { orgId: string; driverId: string; communicationId: string }

interface MessageRow { id: string; thread_id: string; sender_user_id: string | null; body: string; created_at: string }

async function chunked<T>(ids: string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...(await read(ids.slice(i, i + CHUNK))));
  return out;
}

export async function recordDriverStartedAppMessages(admin: SupabaseClient, orgId: string, now: Date = new Date()): Promise<StartedAppMessage[]> {
  const since = new Date(now.getTime() - LOOKBACK_MS).toISOString();
  const { data: msgData, error: msgError } = await admin.from("messages")
    .select("id, thread_id, sender_user_id, body, created_at")
    .eq("org_id", orgId).gte("created_at", since).is("deleted_at", null)
    .order("created_at", { ascending: false }).limit(LIMIT);
  if (msgError) throw new Error(`messages: ${msgError.message}`);
  const msgs = ((msgData ?? []) as MessageRow[]).filter((m) => m.sender_user_id);
  if (msgs.length === 0) return [];

  // The sender is the thread's driver — not an office user writing in a driver's thread.
  const threads = [...new Set(msgs.map((m) => m.thread_id))];
  const parts = await chunked(threads, async (ids) => {
    const { data, error } = await admin.from("thread_participants").select("thread_id, user_id")
      .eq("org_id", orgId).eq("role", "driver").in("thread_id", ids);
    if (error) throw new Error(`thread_participants: ${error.message}`);
    return (data ?? []) as Array<{ thread_id: string; user_id: string }>;
  });
  const driverSeat = new Set(parts.map((p) => `${p.thread_id}|${p.user_id}`));
  const fromDrivers = msgs.filter((m) => driverSeat.has(`${m.thread_id}|${m.sender_user_id}`));
  if (fromDrivers.length === 0) return [];

  const keys = fromDrivers.map((m) => `driver_app:${m.id}`);
  const seen = new Set((await chunked(keys, async (ks) => {
    const { data, error } = await admin.from("communications").select("dedup_key").eq("org_id", orgId).in("dedup_key", ks);
    if (error) throw new Error(`communications: ${error.message}`);
    return (data ?? []) as Array<{ dedup_key: string }>;
  })).map((r) => r.dedup_key));
  const fresh = fromDrivers.filter((m) => !seen.has(`driver_app:${m.id}`));
  if (fresh.length === 0) return [];

  const users = [...new Set(fresh.map((m) => m.sender_user_id!))];
  const driverOf = new Map((await chunked(users, async (ids) => {
    const { data, error } = await admin.from("drivers").select("id, user_id").eq("org_id", orgId).in("user_id", ids);
    if (error) throw new Error(`drivers: ${error.message}`);
    return (data ?? []) as Array<{ id: string; user_id: string }>;
  })).map((d) => [d.user_id, d.id]));

  const out: StartedAppMessage[] = [];
  for (const m of [...fresh].reverse()) {
    const driverId = driverOf.get(m.sender_user_id!);
    if (!driverId) continue;
    const id = await recordCommunication(admin, {
      orgId, channel: "driver_app", direction: "inbound", counterpartKind: "driver", driverId,
      body: redactLinks(m.body), provider: "silvicom", providerMessageId: m.id, dedupKey: `driver_app:${m.id}`,
      authorKind: "counterpart", firstEvent: "delivered", occurredAt: m.created_at,
    });
    if (id) out.push({ orgId, driverId, communicationId: id });
  }
  return out;
}
