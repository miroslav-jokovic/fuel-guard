import type { SupabaseClient } from "@supabase/supabase-js";
import {
  parseSamsaraMessages,
  reconcileSamsaraSends,
  samsaraListedDedupKey,
  SAMSARA_RECONCILE_WINDOW_MS,
  type PendingSamsaraSend,
  type SamsaraListedMessage,
} from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { fetchAllPaged, fetchAllPagedIn } from "../../../lib/paging.js";
import { recordCommunication, recordCommunicationEvent } from "../../messaging/index.js";
import { samsaraFetch } from "../lib/samsaraHttp.js";
import { loadSamsaraToken } from "../lib/samsaraToken.js";
import { NoSamsaraTokenError } from "../samsaraVehicleSync.js";
import { orgsToSync, startTier } from "../lib/tierRunner.js";

/**
 * The `samsara_messages` tier (OPERATIONS-ORCHESTRATOR-PLAN D-ORC15, ORC-M2): every two minutes, read the
 * last day of Samsara driver-app messages and bring them into the communication ledger.
 *
 *   · OUR sends (`samsara.message_driver`) are matched by (driver, text, sentAtMs ± 60 s) because the POST
 *     returned no id → `delivered` (`samsara:matched`; the closest fact Samsara offers — the message is in
 *     the driver's thread). Not found after ten minutes → reported `unverified`, never re-sent.
 *   · `isRead` on an outbound message → `read` (`samsara:read`), once.
 *   · A DRIVER's message → an inbound row, `in_reply_to` the latest outbound message to that driver before
 *     it, and a `replied` fact on that message. The text is stored and shown — never parsed for an
 *     instruction, never allowed to choose a step (D-ORC19).
 *   · A DISPATCH message we did not send (typed in the Samsara dashboard) → an outbound row authored by the
 *     dashboard user, so "every message to driver 4411" includes the ones people sent by hand (D-ORC17).
 *     Skipped while one of our own sends to that driver is within the reconcile window, so a send waiting
 *     to be matched is never also recorded as a second, dashboard message.
 *
 * Steady state writes nothing: rows and facts already in the ledger are skipped before any RPC, so a
 * two-minute cadence over a 24-hour window is ~1 GET and ~3 reads per tick (measured: 61 messages a day).
 * The `unverified` list is returned for the runner's `LedgerAdapter` to settle on `ops_actions` (ORC-K3) —
 * `communications` has no status column to set (status is derived, D-ORC9 rule).
 */

/** How far back each poll reads. A driver may read a message hours later; a day covers a shift. */
export const SAMSARA_MESSAGES_LOOKBACK_MS = 24 * 3_600_000;

export interface MessagesPollResult {
  listed: number;
  refused: number;
  matched: number;
  unverified: string[];
  read: number;
  inbound: number;
  dashboard: number;
  unknownDrivers: number;
}

interface LedgerRow {
  id: string;
  driver_id: string | null;
  direction: "outbound" | "inbound";
  body: string;
  occurred_at: string;
  dedup_key: string;
  provider: string | null;
}

export type SamsaraMessagesFetcher = (startMs: number, endMs: number) => Promise<unknown>;

export function makeSamsaraMessagesFetcher(env: Env, token: string): SamsaraMessagesFetcher {
  return async (startMs, endMs) => {
    const url = new URL("/v1/fleet/messages", env.SAMSARA_API_URL);
    url.searchParams.set("endMs", String(endMs));
    url.searchParams.set("durationMs", String(endMs - startMs));
    const res = await samsaraFetch(env, token, url);
    if (!res.ok) throw new Error(`Samsara GET /v1/fleet/messages: ${res.status}`);
    return res.json();
  };
}

export async function pollSamsaraMessages(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  opts: { now?: Date; fetcher?: SamsaraMessagesFetcher } = {},
): Promise<MessagesPollResult> {
  const nowMs = (opts.now ?? new Date()).getTime();
  let fetcher = opts.fetcher;
  if (!fetcher) {
    const token = await loadSamsaraToken(admin, env, orgId);
    if (!token) throw new NoSamsaraTokenError();
    fetcher = makeSamsaraMessagesFetcher(env, token);
  }
  const startMs = nowMs - SAMSARA_MESSAGES_LOOKBACK_MS;
  const { messages, refused } = parseSamsaraMessages(await fetcher(startMs, nowMs));
  const result: MessagesPollResult = { listed: messages.length, refused, matched: 0, unverified: [], read: 0, inbound: 0, dashboard: 0, unknownDrivers: 0 };

  // ── what the ledger already holds for this window (an hour of slack for clock skew) ───────────
  const since = new Date(startMs - 3_600_000).toISOString();
  const rows = await fetchAllPaged<LedgerRow>((from, to) =>
    admin.from("communications")
      .select("id, driver_id, direction, body, occurred_at, dedup_key, provider")
      .eq("org_id", orgId).eq("channel", "samsara_app").gte("occurred_at", since)
      .order("occurred_at", { ascending: true }).range(from, to));
  const events = await fetchAllPagedIn<{ communication_id: string; event_key: string }>(rows.map((r) => r.id), (ids) => (from, to) =>
    admin.from("communication_events").select("communication_id, event_key")
      .eq("org_id", orgId).in("communication_id", ids as string[]).range(from, to));
  const keysOf = new Map<string, Set<string>>();
  for (const e of events) (keysOf.get(e.communication_id) ?? keysOf.set(e.communication_id, new Set()).get(e.communication_id)!).add(e.event_key);
  const has = (id: string, key: string) => keysOf.get(id)?.has(key) ?? false;
  const known = new Set(rows.map((r) => r.dedup_key));

  // ── Samsara driver id ↔ our driver, inside this org ───────────────────────────────────────────
  const listedIds = [...new Set(messages.map((m) => m.driverId))];
  const ourDriverIds = [...new Set(rows.map((r) => r.driver_id).filter((d): d is string => !!d))];
  const bySamsara = new Map<string, string>();
  const toSamsara = new Map<string, string>();
  const drivers = [
    ...await fetchAllPagedIn<{ id: string; samsara_driver_id: string }>(listedIds, (ids) => (from, to) =>
      admin.from("drivers").select("id, samsara_driver_id").eq("org_id", orgId).in("samsara_driver_id", ids as string[]).range(from, to)),
    ...await fetchAllPagedIn<{ id: string; samsara_driver_id: string }>(ourDriverIds, (ids) => (from, to) =>
      admin.from("drivers").select("id, samsara_driver_id").eq("org_id", orgId).in("id", ids as string[]).range(from, to)),
  ];
  for (const d of drivers) if (d.samsara_driver_id) { bySamsara.set(d.samsara_driver_id, d.id); toSamsara.set(d.id, d.samsara_driver_id); }

  // ── 1. reconcile our own sends (D-ORC15) ──────────────────────────────────────────────────────
  const ours = rows.filter((r) => r.provider === "samsara" && r.direction === "outbound" && has(r.id, "samsara:post"));
  const pending: PendingSamsaraSend[] = ours
    .filter((r) => !has(r.id, "samsara:matched") && !has(r.id, "samsara:post_refused") && r.driver_id && toSamsara.has(r.driver_id))
    .map((r) => ({ communicationId: r.id, samsaraDriverId: toSamsara.get(r.driver_id!)!, text: r.body, sentAtMs: Date.parse(r.occurred_at) }));
  const rec = reconcileSamsaraSends(pending, messages, nowMs);
  result.unverified = rec.unverified;
  const matchedIdx = new Set<SamsaraListedMessage>();
  for (const m of rec.matched) {
    matchedIdx.add(m.message);
    await recordCommunicationEvent(admin, { orgId, communicationId: m.communicationId, kind: "delivered", eventKey: "samsara:matched",
      occurredAt: new Date(m.message.sentAtMs).toISOString(), providerStatus: "listed_in_thread" });
    result.matched += 1;
    if (m.message.isRead && !has(m.communicationId, "samsara:read")) {
      await recordCommunicationEvent(admin, { orgId, communicationId: m.communicationId, kind: "read", eventKey: "samsara:read", providerStatus: "isRead=true" });
      result.read += 1;
    }
  }
  // Already-matched sends: their listed twin may have turned read since.
  const matchedBefore = ours.filter((r) => has(r.id, "samsara:matched") && !has(r.id, "samsara:read") && r.driver_id && toSamsara.has(r.driver_id));
  if (matchedBefore.length > 0) {
    const again = reconcileSamsaraSends(matchedBefore.map((r) => ({ communicationId: r.id, samsaraDriverId: toSamsara.get(r.driver_id!)!, text: r.body, sentAtMs: Date.parse(r.occurred_at) })),
      messages.filter((m) => !matchedIdx.has(m)), nowMs);
    for (const m of again.matched) {
      matchedIdx.add(m.message);
      if (!m.message.isRead) continue;
      await recordCommunicationEvent(admin, { orgId, communicationId: m.communicationId, kind: "read", eventKey: "samsara:read", providerStatus: "isRead=true" });
      result.read += 1;
    }
  }

  // ── 2. everything else Samsara lists, oldest first so a reply finds the message it answers ─────
  const ownNear = (driverId: string, atMs: number) =>
    ours.some((r) => r.driver_id === driverId && Math.abs(Date.parse(r.occurred_at) - atMs) <= SAMSARA_RECONCILE_WINDOW_MS);
  const outboundByDriver = new Map<string, Array<{ id: string; atMs: number }>>();
  for (const r of rows) if (r.direction === "outbound" && r.driver_id) {
    (outboundByDriver.get(r.driver_id) ?? outboundByDriver.set(r.driver_id, []).get(r.driver_id)!).push({ id: r.id, atMs: Date.parse(r.occurred_at) });
  }
  const dashboardIds = new Map(rows.map((r) => [r.dedup_key, r.id]));
  for (const m of [...messages].sort((a, b) => a.sentAtMs - b.sentAtMs)) {
    if (matchedIdx.has(m)) continue;
    const driverId = bySamsara.get(m.driverId);
    if (!driverId) { result.unknownDrivers += 1; continue; }
    const key = samsaraListedDedupKey(m);
    const at = new Date(m.sentAtMs).toISOString();
    if (m.sender.type === "driver") {
      if (known.has(key)) continue;
      const target = (outboundByDriver.get(driverId) ?? []).filter((o) => o.atMs <= m.sentAtMs).at(-1)?.id ?? null;
      const id = await recordCommunication(admin, {
        orgId, channel: "samsara_app", direction: "inbound", counterpartKind: "driver", driverId, body: m.text,
        provider: "samsara", dedupKey: key, authorKind: "counterpart", authorRef: m.sender.name ?? null,
        firstEvent: target ? "replied" : "delivered", occurredAt: at, inReplyTo: target,
      });
      if (id && target) {
        await recordCommunicationEvent(admin, { orgId, communicationId: target, kind: "replied", eventKey: `samsara:reply:${id}`, occurredAt: at });
      }
      if (id) { known.add(key); result.inbound += 1; }
      continue;
    }
    if (m.sender.type !== "dispatch") continue;
    let id = dashboardIds.get(key) ?? null;
    if (!id) {
      if (ownNear(driverId, m.sentAtMs)) continue; // one of ours, still waiting for its match
      id = await recordCommunication(admin, {
        orgId, channel: "samsara_app", direction: "outbound", counterpartKind: "driver", driverId, body: m.text,
        provider: "samsara", dedupKey: key, authorKind: "user", authorRef: m.sender.name ? `samsara_dashboard:${m.sender.name}`.slice(0, 120) : "samsara_dashboard",
        firstEvent: "sent", occurredAt: at,
      });
      if (!id) continue;
      dashboardIds.set(key, id);
      (outboundByDriver.get(driverId) ?? outboundByDriver.set(driverId, []).get(driverId)!).push({ id, atMs: m.sentAtMs });
      result.dashboard += 1;
    }
    if (m.isRead && !has(id, "samsara:read")) {
      const ev = await recordCommunicationEvent(admin, { orgId, communicationId: id, kind: "read", eventKey: "samsara:read", providerStatus: "isRead=true" });
      if (ev) result.read += 1;
    }
  }
  return result;
}

/**
 * Registered by `startSamsaraScheduler` (one line), kept here so the scheduler file stays under its budget.
 * Also keeps `communication_events`' month partitions ahead (once a day, below).
 * No job-ledger kind: like the positions tier, a two-minute poll that wrote a job row every tick would be
 * 720 rows a day saying "nothing new". It logs only when there is something to say.
 */
export function startSamsaraMessagesTier(env: Env): void {
  let partitionsDay = "";
  startTier(env, "messages", 180_000, env.SAMSARA_MESSAGES_SYNC_MINUTES * 60_000, async (admin) => {
    // ORC-M1's month partitions for `communication_events`, once a UTC day (0694: at least one month
    // ahead, idempotent). Here because this tier runs in the one scheduler process; a failure is loud and
    // retried next tick, and partition_health() pages long before the catch-all fills.
    const today = new Date().toISOString().slice(0, 10);
    if (partitionsDay !== today) {
      const { error } = await admin.rpc("communication_events_ensure_partitions");
      if (error) console.error(`[samsara-sched] communication_events partitions: ${error.message}`);
      else partitionsDay = today;
    }
    for (const orgId of await orgsToSync(admin, env)) {
      try {
        const r = await pollSamsaraMessages(admin, env, orgId);
        // `unverified` is NOT a log trigger: it stays in the window for a day and would repeat every tick;
        // the runner settles it on `ops_actions` (ORC-K3) and the desk shows it.
        if (r.refused > 0 || r.inbound > 0) {
          console.log(`[samsara-sched] messages org ${orgId}: ${JSON.stringify({ ...r, unverified: r.unverified.length })}`);
        }
      } catch (e) {
        if (e instanceof NoSamsaraTokenError) continue;
        console.error(`[samsara-sched] messages failed for org ${orgId}:`, e instanceof Error ? e.message : e);
      }
    }
  });
}
