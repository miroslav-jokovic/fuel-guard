import type { SupabaseClient } from "@supabase/supabase-js";
import {
  answeredByKind,
  callOutcome,
  callStatusKind,
  driverMessageCategory,
  normalisePhone,
  spokenOptOut,
  spokenTranscript,
  type CallOutcome,
  type SpokenLine,
} from "@silvicom/shared";
import { recordCommunicationEvent } from "../communications.js";
import { recordDriverMessageChoice } from "../communicationsOptOuts.js";
import { recordDriverContactConsent } from "../driverContactConsents.js";
import { callEventKinds, callHasEvent, readCallTranscript, writeCallTranscript, type CallRow } from "./callLedger.js";

/**
 * What Telnyx tells us about a call, after the signature and the call's identity were checked (voiceWebhooks.ts).
 * Each fact is recorded once per (call, event key) by `record_communication_event`: Telnyx says its events "can be
 * concurrent, duplicated, delayed, or delivered out of order" (checklist C13), so a key per fact — `status:busy`,
 * `amd:machine_start` — makes a retry a no-op, and the status is DERIVED from the set (`communicationStatus`), so
 * the order they land in cannot matter.
 *
 * ── AFTER THE CALL (checklist C14) ─────────────────────────────────────────────────────────────────────
 * `settleCall` runs once per call (`call:summary`): it reads the transcript kept so far, scans what the DRIVER said
 * for opt-out words and records the opt-out on a match (the assistant's tool is the fast path, this is the
 * guarantee — D-ORC73 "unclear = stop"), asks our model for one line (D-ORC97), and records the outcome. It never
 * dials again: a call that went unanswered is left to the problem's run, whose next rung is a text, the app or the
 * office — never a redial loop (D-ORC75: one call per problem, which `problemWasCalled` counts on the run — D-ORC119).
 */

/** A callback's fields, whichever way Telnyx sent them (TeXML's form fields, or a JSON event). */
export type CallParams = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);

/** The fields that carry money on Telnyx's `analyzed` callback, kept as sent (names vary by product; read 2026-12-04). */
function costFields(p: CallParams): Record<string, unknown> {
  return Object.fromEntries(Object.entries(p).filter(([k]) => /cost|price|billed/i.test(k)));
}

export async function recordCallStatus(admin: SupabaseClient, call: CallRow, p: CallParams, at: string): Promise<void> {
  const status = str(p.CallStatus) ?? str(p.call_status);
  const answeredBy = str(p.AnsweredBy) ?? str(p.answered_by);
  if (answeredBy) await recordAmd(admin, call, answeredBy, at);
  if (!status) return;
  if (status.toLowerCase() === "analyzed") {
    await recordCommunicationEvent(admin, { orgId: call.orgId, communicationId: call.id, kind: "completed", eventKey: "telnyx:analyzed", occurredAt: at, providerStatus: "analyzed", detail: costFields(p) });
    return;
  }
  const kind = callStatusKind(status);
  if (!kind) return; // initiated, ringing: progress, not a fact the desk reads
  const hangupSource = str(p.HangupSource);
  await recordCommunicationEvent(admin, {
    orgId: call.orgId, communicationId: call.id, kind, eventKey: `status:${status.toLowerCase()}`, occurredAt: at,
    providerStatus: [status, hangupSource].filter(Boolean).join(" ").slice(0, 200),
    detail: { durationSec: str(p.CallDuration), hangupSource, hangupCause: str(p.HangupCause) },
  });
}

export async function recordAmd(admin: SupabaseClient, call: CallRow, answeredBy: string, at: string): Promise<void> {
  const kind = answeredByKind(answeredBy);
  if (!kind) return;
  await recordCommunicationEvent(admin, { orgId: call.orgId, communicationId: call.id, kind, eventKey: `amd:${answeredBy.toLowerCase().slice(0, 60)}`, occurredAt: at, providerStatus: answeredBy.slice(0, 200), detail: {} });
}

/** The messages a conversation callback or a history update carries, or null when it carries none (or `<REDACTED>`). */
export function conversationMessages(p: CallParams): Array<{ role?: string; content?: unknown; text?: unknown }> | null {
  const data = (p.data as { payload?: Record<string, unknown> } | undefined)?.payload;
  const raw = p.Messages ?? p.messages ?? data?.message_history ?? data?.messages;
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return null; // "<REDACTED>" with retention off (test log), or anything else that is not the history
    }
  }
  return Array.isArray(list) ? (list as Array<{ role?: string; content?: unknown; text?: unknown }>) : null;
}

/** A history update or a conversation's end: keep the longest spoken transcript so far. */
export async function recordConversation(admin: SupabaseClient, call: CallRow, p: CallParams): Promise<void> {
  const messages = conversationMessages(p);
  if (!messages) return;
  const { lines, stripped } = spokenTranscript(messages);
  await writeCallTranscript(admin, call.orgId, call.id, lines, stripped);
}

export type CallOptOutSource = "tool" | "scan";

/**
 * "Stop calling", heard on a call (D-ORC73). Always a fact on the call. On a Shadow call the person who said it was
 * the office tester, NOT the driver, so nothing is written to the driver's opt-outs — the fact records what WOULD
 * have been written. Otherwise both records the driver's word lives in: the category's CALLS opt-out
 * (`driver_message_optouts`, `calls`, source `call` — the driver keeps the texts they agreed to) and the consent
 * record's revocation of calls (`driver_contact_consents`, method `call`, 0713). Stricter than the category alone
 * on purpose: "stop calling" did not say "only about idling", and unclear is stop.
 */
export async function recordCallOptOut(admin: SupabaseClient, call: CallRow, words: string, source: CallOptOutSource, at: string, driverPhone: (orgId: string, driverId: string) => Promise<string | null>): Promise<"recorded" | "shadow" | "already"> {
  const said = words.trim().slice(0, 500) || "stop calling";
  const category = driverMessageCategory(call.templateKey);
  const fact = await recordCommunicationEvent(admin, {
    orgId: call.orgId, communicationId: call.id, kind: "opted_out", eventKey: `optout:${source}`, occurredAt: at, providerStatus: null,
    detail: { said, source, shadow: call.shadow, category, wouldOptOutDriver: call.shadow ? call.driverId : null },
  }, { strict: true });
  if (fact === null) return "already";
  if (call.shadow || !call.driverId) return "shadow";
  if (category) await recordDriverMessageChoice(admin, { orgId: call.orgId, driverId: call.driverId, category, state: "opted_out", source: "call", channel: "calls", at });
  const phone = normalisePhone(await driverPhone(call.orgId, call.driverId));
  if (phone) {
    await recordDriverContactConsent(admin, {
      orgId: call.orgId, driverId: call.driverId, phone, channel: "calls", state: "revoked", method: "call",
      words: said, wordsVersion: null, recordedBy: null, sourceRef: `communications:${call.id}`, at,
    });
  }
  return "recorded";
}

export interface SettleDeps {
  /** D-ORC97: our model's one line; null when no model is configured or it fails (the outcome still lands). */
  summarise(lines: readonly SpokenLine[], outcome: CallOutcome): Promise<string | null>;
  driverPhone(orgId: string, driverId: string): Promise<string | null>;
}

/** Once per call, after its conversation ended or its line closed unanswered. */
export async function settleCall(admin: SupabaseClient, call: CallRow, deps: SettleDeps, at: string): Promise<void> {
  if (await callHasEvent(admin, call.orgId, call.id, "call:summary")) return;
  const transcript = await readCallTranscript(admin, call.orgId, call.id);
  const lines = transcript?.lines ?? [];
  const optOutWords = spokenOptOut(lines);
  if (optOutWords) await recordCallOptOut(admin, call, optOutWords, "scan", at, deps.driverPhone);
  const outcome = callOutcome(await callEventKinds(admin, call.orgId, call.id));
  const summary = lines.length > 0 ? await deps.summarise(lines, outcome).catch((e: unknown) => {
    console.error(`[voice] summary failed call=${call.id}: ${e instanceof Error ? e.message : e}`);
    return null;
  }) : null;
  await recordCommunicationEvent(admin, {
    orgId: call.orgId, communicationId: call.id, kind: "completed", eventKey: "call:summary", occurredAt: at, providerStatus: outcome,
    detail: { outcome, summary, optedOut: optOutWords !== null, lines: lines.length, stripped: transcript?.stripped ?? 0, shadow: call.shadow },
  });
}

/** A status that closes the line. An answered call settles on its conversation's end, the rest here. */
export function closesUnanswered(p: CallParams): boolean {
  const k = callStatusKind(str(p.CallStatus) ?? str(p.call_status));
  return k === "no_answer" || k === "busy" || k === "failed";
}
