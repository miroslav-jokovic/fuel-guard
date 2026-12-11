import type { SupabaseClient } from "@supabase/supabase-js";
import { DRIVER_SEND_UNVERIFIED_AFTER_MS, driverMessageCategory, normalisePhone, type DriverMessageCategory } from "@silvicom/shared";
import { recordCommunication, recordCommunicationEvent } from "../communications.js";
import { driverMessageOptOuts, recordDriverMessageChoice, resumeLineOptOuts } from "../communicationsOptOuts.js";
import { driverForPhone, redactLinks } from "../communicationsSenders.js";

/**
 * What became of a message the orchestrator sent a driver, read from OUR OWN tables (D-ORC15 amended
 * 2026-12-02 — no vendor poll, no reconciliation):
 *   · driver app — `sent` when the thread row exists; `delivered` when its push got an ok ticket
 *     (`notification_events.pushed_at` with no `push_error`); `read` when the driver's `last_read_at` passes
 *     the message; `replied` when the driver's next row in the thread arrives, recorded as an INBOUND message
 *     `in_reply_to` ours.
 *   · SMS — `delivered`/`failed` from Telnyx's `message.finalized` receipt; `replied`/`opted_out` from the
 *     driver line's inbound webhook. SMS has no `read`.
 *   · Neither — a send still only `queued` after 10 minutes is reported `unverified` and never re-sent.
 * A driver's words are DATA (D-ORC19): stored and shown, never read as an instruction by anything here.
 * Each fact is recorded once (`record_communication_event`'s event key), so every function is safe to re-run.
 */

const LOOKBACK_MS = 3 * 86_400_000;
const UNDELIVERED = new Set(["delivery_failed", "sending_failed", "delivery_unconfirmed"]);

interface SentMessage {
  id: string;
  channel: "driver_app" | "sms";
  driver_id: string | null;
  provider_message_id: string | null;
  occurred_at: string;
}
interface EventRow { communication_id: string; kind: string; detail: Record<string, unknown> | null }
interface ThreadMessage { id: string; thread_id: string; created_at: string }

export interface SettleResult {
  recorded: number;
  /** Still only `queued` after DRIVER_SEND_UNVERIFIED_AFTER_MS — for the runner to mark, never to re-send. */
  unverified: string[];
}

/** One org's policy messages from the last three days, settled against our own tables. Org-scoped throughout. */
export async function settleDriverMessages(admin: SupabaseClient, orgId: string, now: Date = new Date()): Promise<SettleResult> {
  const since = new Date(now.getTime() - LOOKBACK_MS).toISOString();
  const { data, error } = await admin.from("communications")
    .select("id, channel, driver_id, provider_message_id, occurred_at")
    .eq("org_id", orgId).eq("direction", "outbound").eq("author_kind", "policy")
    .in("channel", ["driver_app", "sms"]).gte("occurred_at", since).limit(1000);
  if (error) throw new Error(`communications: ${error.message}`);
  const sent = (data ?? []) as SentMessage[];
  if (sent.length === 0) return { recorded: 0, unverified: [] };

  const { data: evData, error: evError } = await admin.from("communication_events")
    .select("communication_id, kind, detail").eq("org_id", orgId)
    .in("communication_id", sent.map((m) => m.id)).gte("recorded_at", since);
  if (evError) throw new Error(`communication_events: ${evError.message}`);
  const events = new Map<string, EventRow[]>();
  for (const e of (evData ?? []) as EventRow[]) events.set(e.communication_id, [...(events.get(e.communication_id) ?? []), e]);
  const has = (id: string, kind: string) => (events.get(id) ?? []).some((e) => e.kind === kind);

  const out: SettleResult = { recorded: 0, unverified: [] };
  const app = sent.filter((m) => m.channel === "driver_app" && m.provider_message_id);
  const rows = await threadMessages(admin, orgId, app.map((m) => m.provider_message_id!));
  const record = async (communicationId: string, kind: "sent" | "delivered" | "read" | "replied", eventKey: string, at: string, detail: Record<string, unknown> = {}) => {
    if (await recordCommunicationEvent(admin, { orgId, communicationId, kind, occurredAt: at, eventKey, detail })) out.recorded += 1;
  };

  for (const m of sent) {
    const settled = ["sent", "failed", "delivered", "read", "replied"].some((k) => has(m.id, k));
    const row = m.channel === "driver_app" ? rows.get(m.provider_message_id ?? "") : undefined;
    if (!settled && row) await record(m.id, "sent", "app:posted", row.created_at, { threadId: row.thread_id, recovered: true });
    else if (!settled && now.getTime() - Date.parse(m.occurred_at) > DRIVER_SEND_UNVERIFIED_AFTER_MS) out.unverified.push(m.id);
  }

  await settleApp(admin, orgId, app, rows, has, events, record);
  return out;
}

async function threadMessages(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Map<string, ThreadMessage>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await admin.from("messages").select("id, thread_id, created_at").eq("org_id", orgId).in("id", ids);
  if (error) throw new Error(`messages: ${error.message}`);
  return new Map(((data ?? []) as ThreadMessage[]).map((r) => [r.id, r]));
}

type Recorder = (communicationId: string, kind: "sent" | "delivered" | "read" | "replied", eventKey: string, at: string, detail?: Record<string, unknown>) => Promise<void>;

/** Push outcome, read marker and reply for each posted app message. */
async function settleApp(
  admin: SupabaseClient,
  orgId: string,
  app: SentMessage[],
  rows: Map<string, ThreadMessage>,
  has: (id: string, kind: string) => boolean,
  events: Map<string, EventRow[]>,
  record: Recorder,
): Promise<void> {
  const posted = app.filter((m) => rows.has(m.provider_message_id!));
  if (posted.length === 0) return;
  const threads = [...new Set(posted.map((m) => rows.get(m.provider_message_id!)!.thread_id))];

  const { data: parts, error: partError } = await admin.from("thread_participants")
    .select("thread_id, user_id, last_read_at").eq("org_id", orgId).eq("role", "driver").in("thread_id", threads);
  if (partError) throw new Error(`thread_participants: ${partError.message}`);
  const drivers = new Map<string, Array<{ user_id: string; last_read_at: string | null }>>();
  for (const p of (parts ?? []) as Array<{ thread_id: string; user_id: string; last_read_at: string | null }>) {
    drivers.set(p.thread_id, [...(drivers.get(p.thread_id) ?? []), p]);
  }

  const pushIds = posted.flatMap((m) => (events.get(m.id) ?? []).map((e) => e.detail?.["notificationId"]).filter((x): x is string => typeof x === "string"));
  const pushed = new Map<string, { pushed_at: string | null; push_error: string | null }>();
  if (pushIds.length > 0) {
    const { data, error } = await admin.from("notification_events").select("id, pushed_at, push_error").eq("org_id", orgId).in("id", pushIds);
    if (error) throw new Error(`notification_events: ${error.message}`);
    for (const n of (data ?? []) as Array<{ id: string; pushed_at: string | null; push_error: string | null }>) pushed.set(n.id, n);
  }

  for (const m of posted) {
    const row = rows.get(m.provider_message_id!)!;
    const people = drivers.get(row.thread_id) ?? [];
    const notificationId = (events.get(m.id) ?? []).map((e) => e.detail?.["notificationId"]).find((x): x is string => typeof x === "string");
    const push = notificationId ? pushed.get(notificationId) : undefined;
    if (!has(m.id, "delivered") && push?.pushed_at && !push.push_error) await record(m.id, "delivered", "app:push", push.pushed_at);
    const reader = people.find((p) => p.last_read_at && Date.parse(p.last_read_at) >= Date.parse(row.created_at));
    if (!has(m.id, "read") && reader) await record(m.id, "read", "app:read", reader.last_read_at!);
    if (!has(m.id, "replied") && m.driver_id) await recordAppReply(admin, orgId, m, row, people.map((p) => p.user_id), record);
  }
}

/** The driver's first row in the thread after ours: an inbound message, and `replied` on ours. */
async function recordAppReply(admin: SupabaseClient, orgId: string, m: SentMessage, row: ThreadMessage, driverUsers: string[], record: Recorder): Promise<void> {
  if (driverUsers.length === 0) return;
  const { data, error } = await admin.from("messages").select("id, body, created_at")
    .eq("org_id", orgId).eq("thread_id", row.thread_id).in("sender_user_id", driverUsers)
    .gt("created_at", row.created_at).order("created_at", { ascending: true }).limit(1);
  if (error) throw new Error(`messages: ${error.message}`);
  const reply = ((data ?? []) as Array<{ id: string; body: string; created_at: string }>)[0];
  if (!reply) return;
  const replyId = await recordCommunication(admin, {
    orgId, channel: "driver_app", direction: "inbound", counterpartKind: "driver", driverId: m.driver_id,
    body: redactLinks(reply.body), provider: "silvicom", providerMessageId: reply.id, dedupKey: `driver_app:${reply.id}`,
    authorKind: "counterpart", firstEvent: "delivered", occurredAt: reply.created_at, inReplyTo: m.id,
  });
  await record(m.id, "replied", "app:replied", reply.created_at, { reply: replyId });
}

/** The orgs that hold this number on the driver line — how a webhook with no org finds one (D-TR19). */
async function orgsForDriverNumber(admin: SupabaseClient, phone: string): Promise<string[]> {
  const { data, error } = await admin.from("driver_text_numbers").select("org_id").eq("phone", phone);
  if (error) throw new Error(`driver_text_numbers: ${error.message}`);
  return [...new Set(((data ?? []) as Array<{ org_id: string }>).map((r) => r.org_id))];
}

/**
 * A Telnyx `message.finalized` receipt for a text on the driver line: `delivered`, or `failed` for a carrier
 * refusal. Found through the number's orgs and the org-first provider index, so no query is unscoped.
 * Returns how many ledger rows it settled (0 for a text that is not a driver-line one).
 */
export async function recordDriverSmsReceipt(admin: SupabaseClient, receipt: { messageId: string; status: string; to: string }): Promise<number> {
  const phone = normalisePhone(receipt.to);
  if (!phone) return 0;
  const kind = receipt.status === "delivered" ? "delivered" : UNDELIVERED.has(receipt.status) ? "failed" : null;
  if (!kind) return 0;
  let settled = 0;
  for (const orgId of await orgsForDriverNumber(admin, phone)) {
    const { data, error } = await admin.from("communications").select("id")
      .eq("org_id", orgId).eq("provider", "telnyx").eq("provider_message_id", receipt.messageId);
    if (error) throw new Error(`communications: ${error.message}`);
    for (const c of (data ?? []) as Array<{ id: string }>) {
      const ev = await recordCommunicationEvent(admin, {
        orgId, communicationId: c.id, kind, eventKey: "telnyx:receipt", providerStatus: receipt.status, detail: {},
      });
      if (ev) settled += 1;
    }
  }
  return settled;
}

/**
 * A driver's text to the driver line, tied to the latest text we sent them there in the last three days: a
 * reply becomes an inbound message plus `replied` on ours; a STOP is `opted_out` on ours (the line's own
 * handler stops the number).
 *
 * A text that answers nothing of ours (nothing sent in three days) is a message the driver STARTED — "truck won't
 * start" arrives exactly that way. Before D-RW83 (lane M, 2026-12-11) it was recorded nowhere but the webhook's
 * log; now it is an inbound message with no `in_reply_to`, in every carrier whose roster names one driver for the
 * number (`lineTexts`' own read — a number two drivers share stays unrecorded rather than guessed). A STOP or START
 * that answers nothing still records nothing: the line's own handler is its record.
 *
 * ORC-M4 (D-ORC37): a STOP to a CATEGORISED text (its template key's namespace, `driverMessageCategory`) also
 * opts the driver out of that category on every channel, so a STOP to an idle reminder ends idle reminders in
 * the app too. A START (`kind: "start"`) resumes what the line's STOP recorded, in every carrier that holds
 * the number, as the line's own START lifts the number's STOP there.
 */
export async function recordDriverLineInbound(
  admin: SupabaseClient,
  phone: string,
  body: string,
  kind: "reply" | "stop" | "start",
  inboundId: string,
  now: Date = new Date(),
  /** How the stop was said: the STOP keyword, or opt-out intent read in a reply (B4, `isOptOutIntent`). */
  stopSource: "sms_stop" | "reply" = "sms_stop",
): Promise<LineInbound> {
  const at = now.toISOString();
  if (kind === "start") {
    const tied = await resumeForNumber(admin, phone, at);
    return { tied, messages: [] };
  }
  const texts = await lineTexts(admin, phone, now);
  const latest = answeredText(texts);
  if (!latest) return kind === "reply" ? { tied: false, messages: await recordStartedText(admin, texts, phone, body, inboundId, at) } : { tied: false, messages: [] };
  if (kind === "stop") {
    // The opt-out first: it is what stops the next message; the ledger's `opted_out` event only reports it.
    // A STOP retried by Telnyx, or said twice, records the opt-out once: only a change is a new fact.
    const category = driverMessageCategory(latest.templateKey);
    if (category && !(await driverMessageOptOuts(admin, latest.orgId, [latest.driverId])).get(latest.driverId)?.has(category)) {
      await recordDriverMessageChoice(admin, { orgId: latest.orgId, driverId: latest.driverId, category, state: "opted_out", source: stopSource, at });
    }
    await recordCommunicationEvent(admin, { orgId: latest.orgId, communicationId: latest.id, kind: "opted_out", occurredAt: at, eventKey: "sms:stop", detail: {} });
    return { tied: true, messages: [] };
  }
  const replyId = await recordCommunication(admin, {
    orgId: latest.orgId, channel: "sms", direction: "inbound", counterpartKind: "driver", driverId: latest.driverId,
    counterpartAddress: phone, body: redactLinks(body).slice(0, 20_000), provider: "telnyx",
    providerMessageId: inboundId || null, dedupKey: inboundId ? `telnyx:${inboundId}` : `sms_in:${phone.replace(/\D/g, "")}:${now.getTime()}`,
    authorKind: "counterpart", firstEvent: "delivered", occurredAt: at, inReplyTo: latest.id,
  });
  await recordCommunicationEvent(admin, { orgId: latest.orgId, communicationId: latest.id, kind: "replied", occurredAt: at, eventKey: `sms:reply:${inboundId || now.getTime()}`, detail: { reply: replyId } });
  return { tied: true, messages: replyId ? [{ orgId: latest.orgId, driverId: latest.driverId, communicationId: replyId }] : [] };
}

/**
 * A driver's text as the ledger now holds it — a reply or a started message — returned so the driver line can hand a
 * `BREAKDOWN` text on to its case (D-RW83 slice 2) without reading the ledger again. A STOP or START returns none.
 */
export interface InboundMessage { orgId: string; driverId: string; communicationId: string }
/** `tied`: the text answered one of ours (a reply, STOP or START it was tied to); `messages`: the ledger rows written. */
export interface LineInbound { tied: boolean; messages: InboundMessage[] }

/** A driver-started text, once per carrier whose roster names its driver (D-RW83). Returns the rows it recorded. */
async function recordStartedText(
  admin: SupabaseClient, texts: readonly LineText[], phone: string, body: string, inboundId: string, at: string,
): Promise<InboundMessage[]> {
  const out: InboundMessage[] = [];
  for (const t of texts) {
    const id = await recordCommunication(admin, {
      orgId: t.orgId, channel: "sms", direction: "inbound", counterpartKind: "driver", driverId: t.driverId,
      counterpartAddress: phone, body: redactLinks(body).slice(0, 20_000), provider: "telnyx", providerMessageId: inboundId || null,
      dedupKey: inboundId ? `telnyx:${inboundId}` : `sms_in:${phone.replace(/\D/g, "")}:${Date.parse(at)}`,
      authorKind: "counterpart", firstEvent: "delivered", occurredAt: at,
    });
    if (id) out.push({ orgId: t.orgId, driverId: t.driverId, communicationId: id });
  }
  return out;
}

/** One carrier's driver behind the number, and the latest text we sent them on the line in the lookback. */
interface LineText {
  orgId: string;
  driverId: string;
  latest: { id: string; at: string; templateKey: string | null } | null;
}

/** For each carrier holding the number whose roster names one driver for it: that driver's latest line text. */
async function lineTexts(admin: SupabaseClient, phone: string, now: Date): Promise<LineText[]> {
  const since = new Date(now.getTime() - LOOKBACK_MS).toISOString();
  const out: LineText[] = [];
  for (const orgId of await orgsForDriverNumber(admin, phone)) {
    const driverId = await driverForPhone(admin, orgId, phone);
    if (!driverId) continue;
    const { data, error } = await admin.from("communications").select("id, occurred_at, template_key")
      .eq("org_id", orgId).eq("driver_id", driverId).eq("channel", "sms").eq("direction", "outbound")
      .gte("occurred_at", since).order("occurred_at", { ascending: false }).limit(1);
    if (error) throw new Error(`communications: ${error.message}`);
    const hit = ((data ?? []) as Array<{ id: string; occurred_at: string; template_key: string | null }>)[0];
    out.push({ orgId, driverId, latest: hit ? { id: hit.id, at: hit.occurred_at, templateKey: hit.template_key } : null });
  }
  return out;
}

/** The text a reply answers: the newest one across every carrier holding the number. */
function answeredText(texts: readonly LineText[]): { orgId: string; driverId: string; id: string; at: string; templateKey: string | null } | null {
  let best: ReturnType<typeof answeredText> = null;
  for (const t of texts) if (t.latest && (!best || t.latest.at > best.at)) best = { orgId: t.orgId, driverId: t.driverId, ...t.latest };
  return best;
}

/** Who a STOP on the driver line came from, in one carrier, and what it answered there (Q-ORC22). */
export interface DriverLineStop {
  orgId: string;
  driverId: string;
  /** Samsara's id for the driver — the desk's key for a driver case; null when the roster has none. */
  samsaraDriverId: string | null;
  driverName: string | null;
  /**
   * The category of the text the STOP answered (`driverMessageCategory`) — the one its opt-out recorded, so only
   * in the carrier that sent that text. Null for an uncategorised text, no text in the lookback, or another
   * carrier holding the same number (its texts end too, but the STOP did not answer them).
   */
  stoppedCategory: DriverMessageCategory | null;
}

/**
 * Every carrier's driver a STOP came from, for the case each carrier's managers get (Q-ORC22). Read by the same
 * selection the opt-out above uses (`lineTexts`, `answeredText`), so the case names the category that was opted
 * out of, never another guess. A number the roster cannot tie to one driver names nobody, so it opens nothing.
 * Org-scoped: the number finds the carriers, every read after that filters on one.
 */
export async function driverLineStops(admin: SupabaseClient, phone: string, now: Date = new Date()): Promise<DriverLineStop[]> {
  const texts = await lineTexts(admin, phone, now);
  const answered = answeredText(texts);
  const out: DriverLineStop[] = [];
  for (const t of texts) {
    const { data, error } = await admin.from("drivers").select("samsara_driver_id, first_name, last_name")
      .eq("org_id", t.orgId).eq("id", t.driverId).maybeSingle();
    if (error) throw new Error(`drivers: ${error.message}`);
    const d = data as { samsara_driver_id: string | null; first_name: string | null; last_name: string | null } | null;
    const name = [d?.first_name, d?.last_name].map((x) => x?.trim()).filter(Boolean).join(" ");
    const isAnswered = answered !== null && answered.orgId === t.orgId && answered.id === t.latest?.id;
    out.push({
      orgId: t.orgId,
      driverId: t.driverId,
      samsaraDriverId: d?.samsara_driver_id?.trim() || null,
      driverName: name || null,
      stoppedCategory: isAnswered ? driverMessageCategory(answered.templateKey) : null,
    });
  }
  return out;
}

/** A START: in each carrier holding the number, the driver it names gets back what the line's STOP opted out of. */
async function resumeForNumber(admin: SupabaseClient, phone: string, at: string): Promise<boolean> {
  let resumed = false;
  for (const orgId of await orgsForDriverNumber(admin, phone)) {
    const driverId = await driverForPhone(admin, orgId, phone);
    if (driverId && (await resumeLineOptOuts(admin, orgId, driverId, at)).length > 0) resumed = true;
  }
  return resumed;
}
