import type { SupabaseClient } from "@supabase/supabase-js";
import { canSendSmsInZones, contactAllowed, nextSmsWindow, DRIVER_TEXT_CONSENT, driverTextHelpReply, isDriverBreakdownText, isHelpMessage, isOptOutIntent, isStartMessage, isStopMessage, normalisePhone, siteHostOf } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { writeAudit } from "../../lib/audit.js";
import { redactNumber, sendSms, smsConfigured, type SmsLine } from "../../lib/sms.js";
import { driverLineStops, recordDriverLineInbound, type DriverLineStop, type InboundMessage } from "./actions/driverMessageFacts.js";
import { claimSmsSend, driverForPhone, recordSmsSend, settleSmsSend, type SmsSendRecord } from "./communicationsSenders.js";
import { answerLineStopOrStart, readDriverContactConsents } from "./driverContactConsents.js";

/**
 * The driver-operations texting line (D-TR19; SAFETY-VIDEOS-AND-QUIZZES-ANALYSIS Q-TR9 (a), 0666).
 *
 * ── WHY A LINE OF ITS OWN ──────────────────────────────────────────────────────────────────────
 * The applicants' toll-free number is filed with the mobile carriers for applicant texts about their
 * own application, sent after the applicant ticks a box on their page. A training link to a hired
 * driver, or to a person the office types in, is neither, and a text outside a number's filing is what
 * gets that number blocked for every applicant on it (`lib/sms.ts` SMS_LINES). So these leave from a
 * third number, filed for what they are, and this file is the only way onto it.
 *
 * ── THE CONSENT IS THE OFFICE'S WORD, RECORDED ─────────────────────────────────────────────────
 * The person is on the phone with the office, not on our page, so there is no box for them to tick
 * and no code to type back. The office member confirms `DRIVER_TEXT_CONSENT` on their behalf; the row
 * keeps who, when and the exact words, and an audit row says the same. The first text names the
 * carrier and says how to stop.
 *
 * ── STOP IS THE PERSON'S, AND ONLY START UNDOES IT ─────────────────────────────────────────────
 * A STOP to this number stops every carrier's row for the number (the message carries a number and
 * nothing else, and a person who says STOP means it). The office confirming "they agreed" again does
 * not lift it: the last word that number sent us was STOP. Their START does.
 *
 * Every office query filters on `org_id`: the service role bypasses RLS.
 */
export const DRIVER_TEXT_LINE: SmsLine = "drivers";

export type DriverNumberState = "agreed" | "stopped" | "none";

export interface DriverLineTexter {
  /** Is the driver-operations number configured on this server at all. */
  available(env: Env): boolean;
  state(admin: SupabaseClient, orgId: string, phone: string): Promise<DriverNumberState>;
  /**
   * Record the office's word that the number agreed. A stopped number stays stopped. `consent` is the words agreed
   * to when they are not the filed script's (`DRIVER_TEXT_CONSENT`) — the owner's attestation (D-ORC121) — so the
   * line's row keeps what was actually agreed.
   */
  agree(admin: SupabaseClient, orgId: string, phone: string, actorId: string, now: Date, consent?: { text: string; version: string }): Promise<DriverNumberState>;
  /** Text an agreed number, inside the hours that are civil everywhere in the US. */
  send(admin: SupabaseClient, env: Env, orgId: string, phone: string, body: string, now: Date, ledger?: DriverLineLedger): Promise<DriverLineSendResult>;
  /**
   * What `send` would answer before it claims and texts — the SAME gates, read only (D-ORC110: Shadow's precheck
   * asks a driver-facing executor's own doors without sending). `send` runs exactly this first, so the two cannot
   * disagree. Null = it would go; else the refusal `send` would return, `quiet_hours` included.
   */
  check(admin: SupabaseClient, env: Env, orgId: string, phone: string, now: Date, ledger?: DriverLineLedger): Promise<DriverLineSendResult | null>;
}

/**
 * What the orchestrator's `messaging.text_driver` adds to the ledger row this send writes (ORC-M2): who it is
 * about and why. The office's own sends pass nothing, and the row is attributed by phone as before (ORC-M3).
 */
export type DriverLineLedger = Pick<SmsSendRecord, "driverId" | "caseId" | "runId" | "actionId" | "templateKey" | "authorKind" | "authorRef" | "sourceKey"> & {
  /**
   * Where the person is, when the caller already knows the exact truck (D-ORC74): the idle text's gate decided on
   * `smsZonesFor` of the stop's own state, and passing those zones here makes the gate and the line read the SAME
   * zones by construction. Omitted, the line asks `zonesOf` (the driver's seated truck).
   */
  zones?: readonly string[];
};

export interface DriverLineSendResult {
  ok: boolean;
  /** The office's sentence for a refusal; null when sent. */
  detail: string | null;
  /**
   * The same refusal as a code, for a caller that is not a person (ORC-M2). `uncertain` = Telnyx did not
   * answer (network, timeout, 5xx): it may have sent, so it is never retried (D-ORC15).
   */
  reason: "texting_off" | "stopped" | "not_agreed" | "quiet_hours" | "provider_refused" | "uncertain" | "replayed" | null;
  /** Telnyx's id, when it accepted the text — what its delivery receipt names. */
  messageId: string | null;
  communicationId: string | null;
  /**
   * On `quiet_hours` only: when the window opens for the SAME zones the gate just refused on
   * (`nextSmsWindow`), so a caller that holds the text (training's held texts, 0769) waits for exactly the
   * minute this line would say yes. Absent on every other answer.
   */
  opensAt?: string;
}

interface NumberRow {
  id: string;
  stopped_at: string | null;
}

async function readNumber(admin: SupabaseClient, orgId: string, phone: string): Promise<NumberRow | null> {
  const { data, error } = await admin.from("driver_text_numbers").select("id, stopped_at").eq("org_id", orgId).eq("phone", phone).maybeSingle();
  if (error) throw new Error(`driver_text_numbers: ${error.message}`);
  return data as NumberRow | null;
}

const stateOf = (row: NumberRow | null): DriverNumberState => (row ? (row.stopped_at ? "stopped" : "agreed") : "none");

/**
 * A number's standing on the driver line, for a reader that does not text (the idle-text detector asks it
 * every minute for the drivers it would text, IDLE-TEXTS D-IT4 check 9). The same row the texter reads.
 */
export async function driverNumberState(admin: SupabaseClient, orgId: string, phone: string): Promise<DriverNumberState> {
  return stateOf(await readNumber(admin, orgId, phone));
}

/**
 * Where the person being texted is, as the time zones they may be in (`smsZonesFor`); `[]` = unknown.
 * D-ORC74: the one quiet-hours rule for texts and calls is 9:00–20:00 AT THE TRUCK'S LOCATION, so the answer is
 * the zones of the state the driver's truck last reported (`orchestration/driverLineZones.ts`). Handed in, not
 * imported: messaging may not import samsara or roster (lint:boundaries) — the shape `drainAlertTexts(…, zoneOf)`
 * already has.
 */
export type DriverLineZones = (admin: SupabaseClient, orgId: string, driverId: string | null) => Promise<string[]>;

const lineRefusal = (reason: NonNullable<DriverLineSendResult["reason"]>, detail: string): DriverLineSendResult =>
  ({ ok: false, detail, reason, messageId: null, communicationId: null });

/**
 * The line's gates, in order, read only: configured, the number's row, the driver's own grant for this number, and
 * the hours at the truck's location. `send` runs them first and `check` runs only them (D-ORC110), so a Shadow
 * precheck and a real send answer from one list. Null = every gate passed.
 */
async function lineGates(zonesOf: DriverLineZones, admin: SupabaseClient, env: Env, orgId: string, phone: string, now: Date, ledger?: DriverLineLedger): Promise<DriverLineSendResult | null> {
  const refused = lineRefusal;
    if (!smsConfigured(env, DRIVER_TEXT_LINE)) return refused("texting_off", "Texting drivers is not set up on this server.");
    const state = stateOf(await readNumber(admin, orgId, phone));
    if (state === "stopped") return refused("stopped", "They replied STOP to our texts.");
    if (state !== "agreed") return refused("not_agreed", "They have not agreed to texts at this number.");
    // Audit 2026-12-04 SHOULD-FIX: the number's row is not the only word. A driver's own consent record (0713) must
    // also hold a standing texts grant FOR THIS NUMBER — so a revocation said to the office, in the app or on a call
    // holds the text even if the line's row was never stopped, and a grant for an old phone does not cover a new
    // one. Both, never either: a form grant (CN1, `web_form`) has no line row, so it cannot text from this number,
    // whose filing names the spoken script only (D-ORC93). A number that is no roster driver's (a training link to a
    // phone-number recipient), or is several drivers' at once, has no consent record to read; it keeps the line's
    // own rule. Every agreement path writes both now (verbal button, training's "they agreed", START).
    const driverId = ledger?.driverId ?? (await driverForPhone(admin, orgId, phone, true));
    if (driverId && !contactAllowed((await readDriverContactConsents(admin, orgId, [driverId])).get(driverId)!, "texts", phone)) {
      return refused("not_agreed", "They have not agreed to texts at this number.");
    }
    // D-ORC74 (2026-12-03 audit §6.5): 9 am–8 pm where the person's truck is — the rule idle texts already used
    // (`smsZonesFor`), replacing this line's old carrier-time-zone clock, so the gate that decides a text and the
    // line that sends it can no longer disagree. A driver whose truck reported no position in the last day, or a
    // person with no truck at all, is UNKNOWN, and unknown is the window that is civil in every US zone at once
    // (1–6 pm Central, `canSendSmsAt`'s rule) — never a guess from the carrier's own zone. Measured 2026-12-04: 177
    // of 206 active drivers resolve to a truck position under a day old. Refused here, not held: an office Send
    // is refused with this sentence; a worker's text is HELD by `textDriver`, which maps the reason.
    // The driver is the caller's when it knows (a worker's text); else the lookup by number above.
    const zones = ledger?.zones ?? (await zonesOf(admin, orgId, driverId));
    if (!canSendSmsInZones(now, zones)) {
      return { ...refused("quiet_hours", "Not texted: we text between 9 am and 8 pm where their truck is (1 to 6 pm Central when we cannot tell). Send again then, or copy the link."), opensAt: nextSmsWindow(now, zones).toISOString() };
    }
  return null;
}

/** The texter, given how to find where the person is. */
export const driverLineTexter = (zonesOf: DriverLineZones): DriverLineTexter => ({
  available: (env) => smsConfigured(env, DRIVER_TEXT_LINE),

  state: driverNumberState,

  async agree(admin, orgId, phone, actorId, now, consent = DRIVER_TEXT_CONSENT) {
    const existing = await readNumber(admin, orgId, phone);
    if (existing) return stateOf(existing);
    const { data, error } = await admin
      .from("driver_text_numbers")
      .insert({ org_id: orgId, phone, agreed_at: now.toISOString(), agreed_by: actorId, consent_text: consent.text })
      .select("id")
      .single();
    // Two sends for one number at once: the other one's row stands, and it says the same thing.
    if ((error as { code?: string } | null)?.code === "23505") return stateOf(await readNumber(admin, orgId, phone));
    if (error || !data) throw new Error(`driver_text_numbers: ${error?.message ?? "no row"}`);
    await writeAudit(admin, {
      orgId,
      actorId,
      action: "driver_texts.agreed",
      entity: "driver_text_numbers",
      entityId: (data as { id: string }).id,
      meta: { phone: redactNumber(phone), consentVersion: consent.version },
    });
    return "agreed";
  },

  check: (admin, env, orgId, phone, now, ledger) => lineGates(zonesOf, admin, env, orgId, phone, now, ledger),

  async send(admin, env, orgId, phone, body, now, ledger) {
    const gated = await lineGates(zonesOf, admin, env, orgId, phone, now, ledger);
    if (gated) return gated;
    const { zones: _zones, ...record } = ledger ?? {};
    // B3 (audit 2026-12-04): a caller with a key chosen before the call (a worker's `driver_sms:<messageId>`) gets
    // the ledger row FIRST, strict, and only the run whose claim is written sends — two runs of one action text
    // the driver once. The office's own Send has no key and records after, as before (ORC-M3).
    // A STOP can land while the gates above ran (the zones read can take a second): the number's state is read again
    // at the last moment (audit SHOULD-FIX) — before the claim, so a claim is never written for a text that then
    // cannot go (a claim with no send would answer every retry `replayed`).
    if (stateOf(await readNumber(admin, orgId, phone)) !== "agreed") return lineRefusal("stopped", "They replied STOP to our texts.");
    let claimed: string | null = null;
    if (record.sourceKey) {
      const c = await claimSmsSend(admin, { orgId, to: phone, body, ...record, sourceKey: record.sourceKey, occurredAt: now.toISOString() });
      if (!c.claimed) return { ok: false, detail: "Already sent.", reason: "replayed", messageId: null, communicationId: c.communicationId };
      claimed = c.communicationId;
    }
    const r = await sendSms(env, { to: phone, body, line: DRIVER_TEXT_LINE });
    // No answer from Telnyx (a thrown fetch carries no status) or its own 5xx: the text may have gone, so it
    // is `uncertain`, never `failed` (ORC-M2). `none` = withheld or unconfigured: certainly not sent.
    const uncertain = !r.ok && r.provider !== "none" && (r.status === undefined || r.status >= 500);
    const communicationId = claimed
      ? (await settleSmsSend(admin, orgId, claimed, { ok: r.ok, uncertain, messageId: r.messageId }, now.toISOString()), claimed)
      : await recordSmsSend(admin, { orgId, to: phone, body, ok: r.ok, uncertain, messageId: r.messageId, ...record }); // ORC-M3, D-ORC17
    if (r.ok) return { ok: true, detail: null, reason: null, messageId: r.messageId ?? null, communicationId };
    return { ok: false, detail: `Not texted${r.detail ? `: ${r.detail}` : "."}`, reason: uncertain ? "uncertain" : "provider_refused", messageId: null, communicationId };
  },
});

/**
 * The office heard the driver say stop (B4): the number is stopped on the line exactly as their STOP would stop it,
 * in this carrier only (the office speaks for its own carrier), so only the driver's own START lifts it (0666).
 * A number that never agreed has no row to stop; the consent revocation the caller writes is then the record.
 */
export async function stopNumberForOffice(admin: SupabaseClient, orgId: string, phone: string, actorId: string, now: Date): Promise<boolean> {
  const { data, error } = await admin.from("driver_text_numbers").update({ stopped_at: now.toISOString(), updated_at: now.toISOString() })
    .eq("org_id", orgId).eq("phone", phone).is("stopped_at", null).select("id");
  if (error) throw new Error(`driver_text_numbers: ${error.message}`);
  const rows = (data ?? []) as { id: string }[];
  for (const r of rows) {
    await writeAudit(admin, { orgId, actorId, action: "driver_texts.stopped", entity: "driver_text_numbers", entityId: r.id, meta: { by: "office" } });
  }
  return rows.length > 0;
}

export interface DriverLineInboundResult {
  stopped: number;
  resumed: number;
  helped: boolean;
  /**
   * On a STOP: who it came from in each carrier holding the number, for the case their managers get (Q-ORC22,
   * opened by `orchestration/driverStopCases.ts` — messaging imports no other module). Empty otherwise.
   */
  stops: DriverLineStop[];
  /**
   * A `BREAKDOWN` text (D-RW83 slice 2, `isDriverBreakdownText`): the ledger rows it became, one per carrier whose
   * roster names the driver, for the unit's case (opened by `orchestration/driverBreakdownTexts.ts` — messaging
   * imports no other module). Empty otherwise, and empty when the ledger could not record it: no row, no case.
   */
  breakdowns: InboundMessage[];
}

/**
 * An inbound text to the driver-operations number (the webhook sends only those here — `inboundSmsLine`):
 * STOP stops every row holding the number, START lifts the person's own STOP, HELP is answered. No org
 * filter ON PURPOSE, as `handleAlertInboundSms`: the message names a number and no carrier.
 */
export async function handleDriverLineInboundSms(admin: SupabaseClient, env: Env, from: string, body: string, now: Date = new Date(), inboundId = ""): Promise<DriverLineInboundResult> {
  const none: DriverLineInboundResult = { stopped: 0, resumed: 0, helped: false, stops: [], breakdowns: [] };
  const phone = normalisePhone(from);
  if (!phone) return none;
  if (isHelpMessage(body)) {
    const sent = await sendSms(env, { to: phone, body: driverTextHelpReply(siteHostOf(env.WEB_APP_URL)), line: DRIVER_TEXT_LINE });
    if (!sent.ok) console.error(`[driver-texts] HELP reply not sent to=${redactNumber(phone)}: ${sent.detail ?? "send failed"}`);
    return { ...none, helped: sent.ok };
  }
  // B4 (audit 2026-12-04; D-ORC73, FCC 26-67): "don't text me" is a STOP said without the keyword. It stops the
  // number exactly as STOP does; its facts name how it was said (`reply`), so the record does not claim a keyword.
  const intent = !isStopMessage(body) && !isStartMessage(body) && isOptOutIntent(body);
  const stop = isStopMessage(body) || intent;
  if (!stop && !isStartMessage(body)) {
    const recorded = await tieToLedger(admin, phone, body, "reply", inboundId, now);
    return isDriverBreakdownText(body) ? { ...none, breakdowns: recorded } : none;
  }
  const update = admin.from("driver_text_numbers").update({ stopped_at: stop ? now.toISOString() : null, updated_at: now.toISOString() }).eq("phone", phone);
  const { data, error } = await (stop ? update.is("stopped_at", null) : update.not("stopped_at", "is", null)).select("id, org_id");
  if (error) throw new Error(`driver_text_numbers: ${error.message}`);
  const rows = (data ?? []) as { id: string; org_id: string }[];
  // The person's own act: no office actor, the reply is the record.
  for (const r of rows) {
    await writeAudit(admin, { orgId: r.org_id, actorId: null, action: stop ? "driver_texts.stopped" : "driver_texts.resumed", entity: "driver_text_numbers", entityId: r.id, meta: { by: "reply" } });
  }
  if (rows.length > 0) console.log(`[driver-texts] ${stop ? "STOP" : "START"} honoured to=${redactNumber(phone)} rows=${rows.length}`);
  await tieToLedger(admin, phone, body, stop ? "stop" : "start", inboundId, now, intent ? "reply" : "sms_stop"); // ORC-M4: STOP and START also move the category opt-outs (D-ORC37)
  await tieToConsents(admin, phone, stop, body, inboundId, now, intent ? "reply" : "sms_stop"); // ORC-CN0: and the consent record (D-ORC72c)
  return stop ? { ...none, stopped: rows.length, stops: await stopsOf(admin, phone, now) } : { ...none, resumed: rows.length };
}

/** Q-ORC22's subjects, after the STOP stands and never able to undo it: a read error is logged and opens nothing. */
async function stopsOf(admin: SupabaseClient, phone: string, now: Date): Promise<DriverLineStop[]> {
  try {
    return await driverLineStops(admin, phone, now);
  } catch (e) {
    console.error(`[driver-texts] STOP case subjects not read to=${redactNumber(phone)}: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}

/**
 * ORC-CN0 (D-ORC72c): a STOP revokes, and a START restores, the driver's texts grant in `driver_contact_consents`
 * as well as the number's row above, so the evidence never falls behind the line's send state while the line
 * still reads `driver_text_numbers`. After the line's own work, and never able to undo it: an error is logged,
 * the STOP above already stands (and the send path still reads the row it set).
 */
async function tieToConsents(admin: SupabaseClient, phone: string, stop: boolean, body: string, inboundId: string, now: Date, how: "sms_stop" | "reply"): Promise<void> {
  try {
    await answerLineStopOrStart(admin, phone, stop, body, now.toISOString(), inboundId ? `sms:${inboundId}` : null, how);
  } catch (e) {
    console.error(`[driver-texts] consent ${stop ? "revocation" : "restore"} not recorded to=${redactNumber(phone)}: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * ORC-M2 (D-ORC15): a reply or a STOP, tied to the text we last sent this driver on the line. After the
 * line's own work, and never able to undo it: a ledger error is logged, the STOP above already stands.
 */
async function tieToLedger(admin: SupabaseClient, phone: string, body: string, kind: "reply" | "stop" | "start", inboundId: string, now: Date, how: "sms_stop" | "reply" = "sms_stop"): Promise<InboundMessage[]> {
  try {
    return (await recordDriverLineInbound(admin, phone, body, kind, inboundId, now, how)).messages;
  } catch (e) {
    console.error(`[driver-texts] ledger ${kind} not recorded to=${redactNumber(phone)}: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}
