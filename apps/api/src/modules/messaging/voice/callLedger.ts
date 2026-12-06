import type { SupabaseClient } from "@supabase/supabase-js";
import { VOICE_SHADOW_TO, type SpokenLine } from "@silvicom/shared";
import { recordCommunication, recordCommunicationEvent } from "../communications.js";

/**
 * A call in the communication ledger (D-ORC17, ORC-V1). A call is ONE `communications` row (channel `call`, provider
 * `telnyx`, `provider_message_id` = Telnyx's `CallSid`) and the facts about it in `communication_events` — the five
 * kinds 0721 added, `failed`, and the summary. Its spoken words are `call_transcripts` (one year, D-ORC100).
 *
 * The dial follows the driver text's B3 order (`claimSmsSend`): the row is written FIRST and strict, then claimed
 * with a once-per-message event (`dial:attempt`). Only the caller whose claim landed dials, so a runner that replays
 * a `call_driver` after a crash, or two runs racing, never ring the phone twice.
 */

export const CALL_CLAIM_KEY = "dial:attempt";

export interface CallClaim {
  orgId: string;
  /** The driver the call is ABOUT; null for the office's own test call (`counterpart_kind = address`). */
  driverId: string | null;
  vehicleId: string | null;
  caseId: string | null;
  runId: string | null;
  actionId: string | null;
  templateKey: string | null;
  /** What the call was for, in words the desk shows — never the transcript. */
  body: string;
  dedupKey: string;
  authorKind: "policy" | "user";
  authorRef: string | null;
  at: string;
}

export async function claimCall(admin: SupabaseClient, c: CallClaim): Promise<{ communicationId: string; claimed: boolean }> {
  const counterpart = c.driverId ? { counterpartKind: "driver" as const, driverId: c.driverId } : { counterpartKind: "address" as const };
  const communicationId = await recordCommunication(admin, {
    orgId: c.orgId, channel: "call", direction: "outbound", ...counterpart,
    // The number actually dialled. In V1 that is always the office test phone, whoever the call is about.
    counterpartAddress: VOICE_SHADOW_TO,
    vehicleId: c.vehicleId, caseId: c.caseId, runId: c.runId, actionId: c.actionId, templateKey: c.templateKey,
    body: c.body, provider: "telnyx", providerMessageId: null, dedupKey: c.dedupKey,
    authorKind: c.authorKind, authorRef: c.authorRef, firstEvent: "queued", occurredAt: c.at,
  }, { strict: true });
  if (!communicationId) throw new Error(`[voice] record ${c.dedupKey}: no row`);
  const claim = await recordCommunicationEvent(admin, {
    orgId: c.orgId, communicationId, kind: "queued", eventKey: CALL_CLAIM_KEY, occurredAt: c.at, detail: {},
  }, { strict: true });
  return { communicationId, claimed: claim !== null };
}

/** The ledger id of a call already CLAIMED under this key (a replay), or null. A read error throws. */
export async function callClaimed(admin: SupabaseClient, orgId: string, dedupKey: string): Promise<string | null> {
  const { data, error } = await admin.from("communications").select("id").eq("org_id", orgId).eq("dedup_key", dedupKey).maybeSingle();
  if (error) throw new Error(`communications: ${error.message}`);
  const id = (data as { id: string } | null)?.id;
  if (!id) return null;
  const ev = await admin.from("communication_events").select("id").eq("org_id", orgId).eq("communication_id", id).eq("event_key", CALL_CLAIM_KEY).limit(1);
  if (ev.error) throw new Error(`communication_events: ${ev.error.message}`);
  return (ev.data ?? []).length > 0 ? id : null;
}

/**
 * The problem a call is counted on (D-ORC119): the run that asks, and the desk case when the call is made inside one.
 * Both are columns of the ledger row (`run_id`, 0719; `case_id`), so each check reads the ledger once per key and
 * takes the union — a message or call that names either belongs to the problem.
 */
export interface CallProblem {
  runId: string;
  caseId: string | null;
}

type ProblemRow = { id: string; occurred_at: string };

/** The ledger's outbound rows of these channels about the problem, by run and then by case; each row once. */
async function problemRows(admin: SupabaseClient, orgId: string, p: CallProblem, channels: readonly string[]): Promise<ProblemRow[]> {
  const keys: Array<["run_id" | "case_id", string]> = [["run_id", p.runId]];
  if (p.caseId) keys.push(["case_id", p.caseId]);
  const rows = new Map<string, ProblemRow>();
  for (const [col, id] of keys) {
    const { data, error } = await admin.from("communications").select("id, occurred_at")
      .eq("org_id", orgId).eq(col, id).eq("direction", "outbound").in("channel", [...channels]);
    if (error) throw new Error(`communications: ${error.message}`);
    for (const r of (data ?? []) as ProblemRow[]) rows.set(r.id, r);
  }
  return [...rows.values()];
}

/** D-ORC75: at most one call per problem (D-ORC119: its run, or its case). Any CLAIMED call counts, whatever became of it. */
export async function problemWasCalled(admin: SupabaseClient, orgId: string, p: CallProblem): Promise<boolean> {
  const ids = (await problemRows(admin, orgId, p, ["call"])).map((r) => r.id);
  if (ids.length === 0) return false;
  const ev = await admin.from("communication_events").select("id").eq("org_id", orgId).in("communication_id", ids).eq("event_key", CALL_CLAIM_KEY).limit(1);
  if (ev.error) throw new Error(`communication_events: ${ev.error.message}`);
  return (ev.data ?? []).length > 0;
}

const REACHED = new Set(["sent", "delivered", "read"]);

/**
 * Checklist A3, rung 3 (the Hirschbach pattern, §7.1): the app message and the text went first. True when a message
 * from this problem's run (or case) — app or text — is known to have gone out, and the driver has written nothing
 * since the first one. A read error throws: a dialer that cannot tell must not call.
 */
export async function messagedWithoutReply(admin: SupabaseClient, orgId: string, driverId: string, p: CallProblem): Promise<boolean> {
  const out = await problemRows(admin, orgId, p, ["sms", "driver_app"]);
  if (out.length === 0) return false;
  const ev = await admin.from("communication_events").select("communication_id, kind").eq("org_id", orgId).in("communication_id", out.map((o) => o.id));
  if (ev.error) throw new Error(`communication_events: ${ev.error.message}`);
  const went = new Set(((ev.data ?? []) as Array<{ communication_id: string; kind: string }>).filter((e) => REACHED.has(e.kind)).map((e) => e.communication_id));
  const sent = out.filter((o) => went.has(o.id));
  if (sent.length === 0) return false;
  const first = sent.reduce((a, b) => (Date.parse(b.occurred_at) < Date.parse(a.occurred_at) ? b : a)).occurred_at;
  const replies = await admin.from("communications").select("id").eq("org_id", orgId).eq("driver_id", driverId)
    .eq("direction", "inbound").gt("occurred_at", first).limit(1);
  if (replies.error) throw new Error(`communications: ${replies.error.message}`);
  return (replies.data ?? []).length === 0;
}

export interface CallRow {
  id: string;
  orgId: string;
  driverId: string | null;
  callSid: string | null;
  templateKey: string | null;
  /** Shadow: it rang the office test phone, so whoever spoke was NOT the driver (derived from the number rung). */
  shadow: boolean;
}

/**
 * The call a callback names by `ref`. Read by id alone, ON PURPOSE: a webhook carries no carrier, and the id is
 * ours, minted at the dial. What makes it safe is the caller's next check — the SIGNED body's CallSid must equal
 * this row's `provider_message_id` (voiceWebhooks.ts) — and every write after it carries this row's own org.
 */
export async function readCallByRef(admin: SupabaseClient, ref: string): Promise<CallRow | null> {
  const { data, error } = await admin.from("communications").select("id, org_id, driver_id, provider_message_id, template_key, channel, counterpart_address")
    .eq("id", ref).maybeSingle();
  if (error) throw new Error(`communications: ${error.message}`);
  const r = data as { id: string; org_id: string; driver_id: string | null; provider_message_id: string | null; template_key: string | null; channel: string; counterpart_address: string | null } | null;
  if (!r || r.channel !== "call") return null;
  return { id: r.id, orgId: r.org_id, driverId: r.driver_id, callSid: r.provider_message_id, templateKey: r.template_key, shadow: r.counterpart_address === VOICE_SHADOW_TO };
}

/** The kinds recorded on a call so far (for its outcome). */
export async function callEventKinds(admin: SupabaseClient, orgId: string, communicationId: string): Promise<string[]> {
  const { data, error } = await admin.from("communication_events").select("kind").eq("org_id", orgId).eq("communication_id", communicationId);
  if (error) throw new Error(`communication_events: ${error.message}`);
  return ((data ?? []) as Array<{ kind: string }>).map((e) => e.kind);
}

/**
 * D-ORC100: the spoken words, kept a year. Telnyx sends the history so far on every update, out of order and
 * sometimes twice (checklist C13), so the LONGEST history wins: a shorter or equal one changes nothing. Only
 * `lines` and `stripped` may change (CT010, 0721).
 */
export async function writeCallTranscript(admin: SupabaseClient, orgId: string, communicationId: string, lines: readonly SpokenLine[], stripped: number): Promise<void> {
  if (lines.length === 0) return;
  const { error } = await admin.from("call_transcripts").insert({ org_id: orgId, communication_id: communicationId, lines, stripped });
  if (!error) return;
  if (error.code !== "23505") throw new Error(`call_transcripts: ${error.message}`);
  const prior = await readCallTranscript(admin, orgId, communicationId);
  if (prior && prior.lines.length >= lines.length) return;
  const up = await admin.from("call_transcripts").update({ lines, stripped }).eq("org_id", orgId).eq("communication_id", communicationId);
  if (up.error) throw new Error(`call_transcripts: ${up.error.message}`);
}

export async function readCallTranscript(admin: SupabaseClient, orgId: string, communicationId: string): Promise<{ lines: SpokenLine[]; stripped: number } | null> {
  const { data, error } = await admin.from("call_transcripts").select("lines, stripped").eq("org_id", orgId).eq("communication_id", communicationId).maybeSingle();
  if (error) throw new Error(`call_transcripts: ${error.message}`);
  return (data as { lines: SpokenLine[]; stripped: number } | null) ?? null;
}

/** Whether this call already holds a fact under this key (the settle runs once). */
export async function callHasEvent(admin: SupabaseClient, orgId: string, communicationId: string, eventKey: string): Promise<boolean> {
  const { data, error } = await admin.from("communication_events").select("id").eq("org_id", orgId).eq("communication_id", communicationId).eq("event_key", eventKey).limit(1);
  if (error) throw new Error(`communication_events: ${error.message}`);
  return (data ?? []).length > 0;
}
