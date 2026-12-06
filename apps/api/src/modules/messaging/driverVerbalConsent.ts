import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DRIVER_CALLS_QUESTION,
  DRIVER_TEXT_CONSENT,
  DRIVER_VERBAL_CALLS_CONSENT,
  driverTextVerbalScript,
  newestContactFacts,
  contactAllowed,
  normalisePhone,
  type ContactChannel,
  type ContactChannelView,
  type ContactConsentFact,
  type DriverContactConsentView,
  type DriverVerbalScript,
  type RecordVerbalConsentRequest,
} from "@silvicom/shared";
import { writeAudit } from "../../lib/audit.js";
import { redactNumber } from "../../lib/sms.js";
import { driverForPhone } from "./communicationsSenders.js";
import { readDriverContactConsents, recordDriverContactConsent } from "./driverContactConsents.js";
import { driverNumberState, stopNumberForOffice, type DriverLineTexter, type DriverNumberState } from "./driverLine.js";

/**
 * "Record verbal consent" on the driver's page (Q-ORC45 answered (a) by the owner, 2026-12-04; ORC-CN0, D-ORC72a).
 *
 * ── WHY A BRIDGE, AND WHY IT MATCHES THE FILING ─────────────────────────────────────────────────────
 * The consent portal (CN1, D-ORC80) may text a driver for consent only once CN2's filing amendment is verified,
 * about five days out. The +1 877 503 0525 filing names a VERBAL opt-in read from a script (D-TR19), so this button
 * is consent the carrier already accepts: the office reads the filed script, the driver says yes, the office records
 * it. Without it a slow CN2 leaves idling's `on` (D-ORC83) with nobody it may text.
 *
 * ── TWO ANSWERS, TWO ROWS ───────────────────────────────────────────────────────────────────────────
 * Texts and calls are separate grants (D-ORC72e, D-ORC81): the calls question is asked after the texts script and
 * each yes is its own `driver_contact_consents` row, `method = verbal`, with the exact words, their version and who
 * recorded it. A texts yes ALSO records the number's agreement on the driver line (`texter.agree`), because the line
 * still sends on `driver_text_numbers` (D-ORC72c): a grant here without that row would text nobody.
 *
 * ── A STOP OUTRANKS THE OFFICE ──────────────────────────────────────────────────────────────────────
 * A number that replied STOP stays stopped until its own START (0666): a texts yes for it is refused (`stopped`), so
 * the evidence never says "agreed" while the line says "stopped". A calls yes is not a text and is not refused by it.
 *
 * Every query is org-scoped: the service role bypasses RLS.
 */

export type VerbalConsentRefusal = "unknown_driver" | "no_phone" | "stopped" | "script_changed";

/** Who the script names and where its terms live: the carrier says its own name, the terms are on its site. */
export interface ScriptOf {
  carrier: string;
  siteHost: string;
}

export async function driverPhone(admin: SupabaseClient, orgId: string, driverId: string): Promise<{ found: boolean; phone: string | null }> {
  const { data, error } = await admin.from("drivers").select("id, phone").eq("org_id", orgId).eq("id", driverId).maybeSingle();
  if (error) throw new Error(`drivers: ${error.message}`);
  const row = data as { id: string; phone: string | null } | null;
  return { found: !!row, phone: row ? normalisePhone(row.phone) : null };
}

const viewOf = (f: ContactConsentFact | undefined): ContactChannelView =>
  f ? { state: f.state, at: f.recordedAt, method: f.method } : { state: "none", at: null, method: null };

/**
 * The verbal script for this carrier, as the page shows it and as a grant stores it (audit 2026-12-04 SHOULD-FIX):
 * built HERE, once, so the screen and the record cannot drift. Before this the page assembled its own copy with a
 * blank carrier and the browser's host, while the grant stored the carrier's name and the configured site.
 */
export function verbalScript({ carrier, siteHost }: ScriptOf): DriverVerbalScript {
  return {
    texts: { read: driverTextVerbalScript(carrier, siteHost), confirm: DRIVER_TEXT_CONSENT.text, version: DRIVER_TEXT_CONSENT.version },
    calls: { read: DRIVER_CALLS_QUESTION, confirm: DRIVER_VERBAL_CALLS_CONSENT.text, version: DRIVER_VERBAL_CALLS_CONSENT.version },
  };
}

/** The driver page's view: each channel's newest fact, whether the number said STOP, and the script to read. Null for another carrier's driver. */
export async function driverContactConsentView(admin: SupabaseClient, orgId: string, driverId: string, script: ScriptOf): Promise<DriverContactConsentView | null> {
  const { found, phone } = await driverPhone(admin, orgId, driverId);
  if (!found) return null;
  const { data, error } = await admin.from("driver_contact_consents").select("channel, state, method, phone, recorded_at")
    .eq("org_id", orgId).eq("driver_id", driverId);
  if (error) throw new Error(`driver_contact_consents: ${error.message}`);
  const facts = ((data ?? []) as Array<{ channel: ContactChannel; state: ContactConsentFact["state"]; method: ContactConsentFact["method"]; phone: string; recorded_at: string }>)
    .map((r): ContactConsentFact => ({ channel: r.channel, state: r.state, method: r.method, phone: r.phone, recordedAt: r.recorded_at }));
  const newest = newestContactFacts(facts);
  const lineStopped = phone ? (await driverNumberState(admin, orgId, phone)) === "stopped" : false;
  return { phone, texts: viewOf(newest.get("texts")), calls: viewOf(newest.get("calls")), lineStopped, script: verbalScript(script) };
}

/** The words a verbal grant stores: what was read, then what the office confirmed. */
export function verbalWords(channel: ContactChannel, script: ScriptOf): { words: string; version: string } {
  const step = verbalScript(script)[channel];
  return { words: `${step.read}\n\n${step.confirm}`, version: step.version };
}

export async function recordVerbalConsent(
  admin: SupabaseClient,
  texter: DriverLineTexter,
  ctx: { orgId: string; actorId: string; carrier: string; siteHost: string; now: Date },
  driverId: string,
  body: RecordVerbalConsentRequest,
): Promise<{ ok: true; view: DriverContactConsentView } | { ok: false; reason: VerbalConsentRefusal }> {
  const { found, phone } = await driverPhone(admin, ctx.orgId, driverId);
  if (!found) return { ok: false, reason: "unknown_driver" };
  if (!phone) return { ok: false, reason: "no_phone" };
  const channels = (["texts", "calls"] as const).filter((c) => body[c]);
  // What was read must be what is stored: a step whose version moved while the panel was open is refused whole.
  if (channels.some((c) => body.versions[c] !== verbalScript(ctx)[c].version)) return { ok: false, reason: "script_changed" };
  if (body.texts && (await driverNumberState(admin, ctx.orgId, phone)) === "stopped") return { ok: false, reason: "stopped" };

  for (const channel of channels) {
    const { words, version } = verbalWords(channel, ctx);
    await recordDriverContactConsent(admin, {
      orgId: ctx.orgId, driverId, phone, channel, state: "granted", method: "verbal", words, wordsVersion: version,
      recordedBy: ctx.actorId, at: ctx.now.toISOString(),
    });
  }
  // After the evidence, never before: a grant without the line's row texts nobody; the reverse would text without one.
  if (body.texts) await texter.agree(admin, ctx.orgId, phone, ctx.actorId, ctx.now);
  await writeAudit(admin, {
    orgId: ctx.orgId, actorId: ctx.actorId, action: "driver_consent.verbal_recorded", entity: "drivers", entityId: driverId,
    meta: { channels, phone: redactNumber(phone) },
  });
  return { ok: true, view: (await driverContactConsentView(admin, ctx.orgId, driverId, ctx))! };
}

/**
 * "They asked us to stop" (B4; D-ORC73, FCC 26-67 "any reasonable means"): the driver told a person. One `office`
 * revocation per channel named, with what they said and who heard it, written even when the newest fact is already
 * a revocation (the office's hearing it is its own fact). A texts stop also stops the number on the line, so the
 * line refuses to text it until the driver's own START — the office cannot lift what it records here.
 */
export async function recordOfficeStop(
  admin: SupabaseClient,
  ctx: { orgId: string; actorId: string; now: Date } & ScriptOf,
  driverId: string,
  body: { texts: boolean; calls: boolean; said: string },
): Promise<{ ok: true; view: DriverContactConsentView } | { ok: false; reason: VerbalConsentRefusal }> {
  const { found, phone } = await driverPhone(admin, ctx.orgId, driverId);
  if (!found) return { ok: false, reason: "unknown_driver" };
  if (!phone) return { ok: false, reason: "no_phone" };
  const channels = (["texts", "calls"] as const).filter((c) => body[c]);
  const words = body.said.trim() || `Told the office to stop ${channels.join(" and ")}.`;
  for (const channel of channels) {
    await recordDriverContactConsent(admin, {
      orgId: ctx.orgId, driverId, phone, channel, state: "revoked", method: "office", words, wordsVersion: null,
      recordedBy: ctx.actorId, at: ctx.now.toISOString(),
    });
  }
  if (body.texts) await stopNumberForOffice(admin, ctx.orgId, phone, ctx.actorId, ctx.now);
  await writeAudit(admin, {
    orgId: ctx.orgId, actorId: ctx.actorId, action: "driver_consent.office_stop", entity: "drivers", entityId: driverId,
    meta: { channels, phone: redactNumber(phone) },
  });
  return { ok: true, view: (await driverContactConsentView(admin, ctx.orgId, driverId, ctx))! };
}

/**
 * Training's "they agreed to texts" (audit 2026-12-04 SHOULD-FIX): the training Send box shows the same filed script
 * (D-TR19), and its tick was recorded only on the line (`driver_text_numbers`), so the driver's consent record said
 * "not asked" for a driver the line would text. Now the tick writes the driver's texts grant FIRST — the same
 * `verbal` grant, words and version the verbal button stores — then agrees the number; the send gate reads both.
 *
 * A stopped number records nothing (only their START lifts it). A grant already standing for this number is not
 * written again: the office ticking the box on every Send is one consent, not many. A number that is no roster
 * driver's (a phone-number recipient) has no record to write; the line's row is its only record, as before.
 */
export async function agreeTextsOnTheirWord(
  admin: SupabaseClient,
  texter: DriverLineTexter,
  ctx: { orgId: string; actorId: string; now: Date } & ScriptOf,
  phone: string,
  driverId: string | null,
): Promise<DriverNumberState> {
  if ((await texter.state(admin, ctx.orgId, phone)) === "stopped") return "stopped";
  const driver = driverId ?? (await driverForPhone(admin, ctx.orgId, phone, true));
  if (driver && !contactAllowed((await readDriverContactConsents(admin, ctx.orgId, [driver])).get(driver)!, "texts", phone)) {
    const { words, version } = verbalWords("texts", ctx);
    await recordDriverContactConsent(admin, {
      orgId: ctx.orgId, driverId: driver, phone, channel: "texts", state: "granted", method: "verbal", words, wordsVersion: version,
      recordedBy: ctx.actorId, sourceRef: "training_send", at: ctx.now.toISOString(),
    });
  }
  return texter.agree(admin, ctx.orgId, phone, ctx.actorId, ctx.now);
}

/**
 * The driver line as training holds it (handed in by app.ts — training may not import messaging): the same texter,
 * with `agree` writing the consent record too. `scriptOf` names the carrier and site the grant's words carry.
 */
export function trainingDriverLine(texter: DriverLineTexter, scriptOf: (admin: SupabaseClient, orgId: string) => Promise<ScriptOf>) {
  return {
    available: texter.available,
    state: texter.state,
    send: texter.send,
    agree: async (admin: SupabaseClient, orgId: string, phone: string, actorId: string, now: Date, driverId: string | null) =>
      agreeTextsOnTheirWord(admin, texter, { orgId, actorId, now, ...(await scriptOf(admin, orgId)) }, phone, driverId),
  };
}
