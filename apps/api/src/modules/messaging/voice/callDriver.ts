import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import {
  callDriverAction,
  callDynamicVariables,
  callPreDial,
  canSendSmsInZones,
  contactAllowed,
  driverMessageCategory,
  normalisePhone,
  VOICE_SHADOW_TO,
  type CallDriverInput,
  type CallDriverOutcome,
  type CallFacts,
  type CallPreDial,
} from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { recordCommunicationEvent, setProviderMessageId } from "../communications.js";
import { driverMessageOptOuts } from "../communicationsOptOuts.js";
import { readDriverContactConsents } from "../driverContactConsents.js";
import { callClaimed, claimCall, messagedWithoutReply, problemWasCalled } from "./callLedger.js";
import { dialAiCall, voiceConfig, type VoiceConfig, type VoiceFetch } from "./telnyxVoice.js";

/**
 * `messaging.call_driver` (ORC-V1, D-ORC75; §7.1): one AI call about one problem, Shadow only.
 *
 * ── WHAT DECIDES, AND WHERE IT IS READ ──────────────────────────────────────────────────────────────
 * `callPreDial` (shared) is checklist A as one pure decision. Its facts are read here from their owners: consent
 * (`driver_contact_consents`, D-ORC72e — a calls grant AT the number on file), the category opt-out
 * (`driver_message_optouts`, kind `call`, D-ORC73), one call per problem and rung 3 (the ledger). Three facts live in
 * other modules — the ELD duty status, the truck's speed and its time zones — and the kill switch in the engine, so
 * they arrive as `CallRails`, composed in `orchestration/voiceRails.ts` (lint:boundaries: messaging imports no
 * roster, samsara or ops).
 *
 * ── SHADOW: EVERY GATE ON THE DRIVER, THE PHONE IN THE OFFICE ───────────────────────────────────────
 * The coordinator's V1 rule: Shadow calls go to 872-800-8639 only. So every check is asked about the REAL driver,
 * as V2 will ask it — a call this would refuse is refused — and the dial goes to `VOICE_SHADOW_TO`, the office test
 * phone, carrying the real problem's facts (D-ORC98: only that problem's, never the driver's record). The ledger row
 * names the driver it was about and the number it actually rang. `dialAiCall` refuses any other number.
 *
 * ── ORDER ───────────────────────────────────────────────────────────────────────────────────────────
 * replay check → driver and phone → the gates → claim (row first, strict) → dial → settle. Nothing is written
 * before the gates pass, so a refused call leaves no ledger row; a call claimed and then refused by Telnyx is
 * `failed` on its row, and still counts as the problem's one call — a second dial would be a redial loop.
 */

export interface CallRails {
  /** The kill switch: the global `ops.disabled`, or this carrier's cap at `off`. A failed read is "off". */
  switchedOff(orgId: string): Promise<boolean>;
  /** The driver's newest ELD duty status within HOS_FRESH_MS, else `unknown` (D-ORC71). */
  duty(orgId: string, driverId: string, now: Date): Promise<"driving" | "not_driving" | "unknown">;
  /** The truck's newest speed, mph, within HOS_FRESH_MS, else null. `vehicleId` null = the driver's truck. */
  speedMph(orgId: string, driverId: string, vehicleId: string | null, now: Date): Promise<number | null>;
  /** The time zones the driver may be in (driverLineZones); `[]` = the strict all-US window. */
  zones(orgId: string, driverId: string, now: Date): Promise<string[]>;
}

export interface CallContext {
  orgId: string;
  /** `policy:<key>@<version>` — the playbook that asked, written on the ledger row. */
  policyRef: string | null;
  now?: Date;
  rails: CallRails;
  fetch?: VoiceFetch;
}

type Gate = { decision: CallPreDial; cfg: VoiceConfig | null } | { early: CallDriverOutcome };

async function gate(admin: SupabaseClient, env: Env, ctx: CallContext, input: ReturnType<typeof callDriverAction.input.parse>, now: Date): Promise<Gate> {
  const cfg = voiceConfig(env);
  if (!cfg) return { early: { outcome: "refused", reason: "not_configured", communicationId: null } };
  const { data, error } = await admin.from("drivers").select("id, phone").eq("org_id", ctx.orgId).eq("id", input.driverId).maybeSingle();
  if (error) throw new Error(`drivers: ${error.message}`);
  const driver = data as { id: string; phone: string | null } | null;
  if (!driver) return { early: { outcome: "refused", reason: "unknown_driver", communicationId: null } };
  const phone = normalisePhone(driver.phone);
  if (!phone) return { early: { outcome: "refused", reason: "no_phone", communicationId: null } };
  const category = driverMessageCategory(input.templateKey);
  const problem = { runId: input.runId, caseId: input.caseId }; // D-ORC119: the run, and the case when there is one

  const [switchedOff, consents, optOuts, alreadyCalled, rung3, duty, speedMph, zones] = await Promise.all([
    ctx.rails.switchedOff(ctx.orgId),
    readDriverContactConsents(admin, ctx.orgId, [driver.id]),
    driverMessageOptOuts(admin, ctx.orgId, [driver.id], "call"),
    problemWasCalled(admin, ctx.orgId, problem),
    messagedWithoutReply(admin, ctx.orgId, driver.id, problem),
    ctx.rails.duty(ctx.orgId, driver.id, now),
    ctx.rails.speedMph(ctx.orgId, driver.id, input.vehicleId, now),
    ctx.rails.zones(ctx.orgId, driver.id, now),
  ]);
  const consent = consents.get(driver.id);
  const decision = callPreDial({
    switchedOff,
    callsGranted: consent ? contactAllowed(consent, "calls", phone) : false,
    optedOut: category !== null && (optOuts.get(driver.id)?.has(category) ?? false),
    alreadyCalled,
    messagedWithoutReply: rung3,
    duty,
    speedMph,
    inHours: canSendSmsInZones(now, zones),
  });
  return { decision, cfg };
}

function notDialled(d: Exclude<CallPreDial, { dial: true }>): CallDriverOutcome {
  if (d.outcome === "opted_out") return { outcome: "opted_out", communicationId: null };
  if (d.outcome === "held") return { outcome: "held", reason: d.reason, communicationId: null };
  return { outcome: "refused", reason: d.reason, communicationId: null };
}

/** D-ORC110's precheck: every gate, no write, no dial. Null = the call would have gone. */
export async function callDriverPrecheck(admin: SupabaseClient, env: Env, ctx: CallContext, raw: CallDriverInput): Promise<string | null> {
  const input = callDriverAction.input.parse(raw);
  const now = ctx.now ?? new Date();
  if (await callClaimed(admin, ctx.orgId, `driver_call:${input.callId}`)) return null;
  const g = await gate(admin, env, ctx, input, now);
  if ("early" in g) return g.early.outcome === "refused" ? g.early.reason : g.early.outcome;
  if (g.decision.dial) return null;
  return g.decision.outcome === "opted_out" ? "opted_out" : g.decision.reason;
}

export async function callDriver(admin: SupabaseClient, env: Env, ctx: CallContext, raw: CallDriverInput): Promise<CallDriverOutcome> {
  const input = callDriverAction.input.parse(raw);
  const now = ctx.now ?? new Date();
  const dedupKey = `driver_call:${input.callId}`;
  const prior = await callClaimed(admin, ctx.orgId, dedupKey);
  if (prior) return { outcome: "replayed", communicationId: prior };

  const g = await gate(admin, env, ctx, input, now);
  if ("early" in g) return g.early;
  if (!g.decision.dial) return notDialled(g.decision);

  const { communicationId, claimed } = await claimCall(admin, {
    orgId: ctx.orgId, driverId: input.driverId, vehicleId: input.vehicleId, caseId: input.caseId, runId: input.runId,
    actionId: input.actionId, templateKey: input.templateKey, body: callBody(input.facts, true), dedupKey,
    authorKind: "policy", authorRef: ctx.policyRef, at: now.toISOString(),
  });
  if (!claimed) return { outcome: "replayed", communicationId };
  return dialAndSettle(admin, g.cfg!, ctx, communicationId, input.facts, now);
}

/**
 * The office's own test call (ORC-V1's "one live test call"): fixed test facts to the office test phone, with the
 * kill switch and the configuration as its only gates — no driver is involved, so there is no driver to ask about.
 * It exercises the webhooks, the signature on every request, the outcome kinds and the transcript, end to end.
 */
export async function officeTestCall(admin: SupabaseClient, env: Env, ctx: Omit<CallContext, "policyRef"> & { userId: string }): Promise<CallDriverOutcome> {
  const now = ctx.now ?? new Date();
  const cfg = voiceConfig(env);
  if (!cfg) return { outcome: "refused", reason: "not_configured", communicationId: null };
  if (await ctx.rails.switchedOff(ctx.orgId)) return { outcome: "refused", reason: "switched_off", communicationId: null };
  const facts: CallFacts = { driverFirstName: "Test", truck: "test truck 000", place: "the Silvicom yard", idleMinutes: 25 };
  const { communicationId, claimed } = await claimCall(admin, {
    orgId: ctx.orgId, driverId: null, vehicleId: null, caseId: null, runId: null, actionId: null, templateKey: "idling.call_test",
    body: callBody(facts, true), dedupKey: `office_test_call:${randomUUID()}`, authorKind: "user", authorRef: ctx.userId, at: now.toISOString(),
  });
  if (!claimed) return { outcome: "replayed", communicationId };
  return dialAndSettle(admin, cfg, ctx, communicationId, facts, now);
}

/** What the desk shows for a call: what it was about and where it rang. Never the transcript. */
export function callBody(f: CallFacts, shadow: boolean): string {
  const about = `Automated call about truck ${f.truck}: idling about ${f.idleMinutes} min at ${f.place}.`;
  return shadow ? `${about} Shadow — placed to the office test phone ${VOICE_SHADOW_TO}, not the driver.` : about;
}

async function dialAndSettle(admin: SupabaseClient, cfg: VoiceConfig, ctx: Pick<CallContext, "orgId" | "fetch">, communicationId: string, facts: CallFacts, now: Date): Promise<CallDriverOutcome> {
  const r = await dialAiCall(cfg, VOICE_SHADOW_TO, communicationId, callDynamicVariables(facts, communicationId), ctx.fetch);
  const at = new Date().toISOString();
  if (r.ok) {
    await setProviderMessageId(admin, ctx.orgId, communicationId, r.callSid);
    await recordCommunicationEvent(admin, { orgId: ctx.orgId, communicationId, kind: "sent", eventKey: "telnyx:accepted", occurredAt: at, detail: { shadow: true, dialledAt: now.toISOString() } });
    return { outcome: "dialled", communicationId, callSid: r.callSid };
  }
  if (r.uncertain) return { outcome: "uncertain", communicationId };
  await recordCommunicationEvent(admin, { orgId: ctx.orgId, communicationId, kind: "failed", eventKey: "telnyx:refused", occurredAt: at, providerStatus: r.detail.slice(0, 200), detail: { status: r.status } });
  return { outcome: "refused", reason: "provider_refused", communicationId };
}
