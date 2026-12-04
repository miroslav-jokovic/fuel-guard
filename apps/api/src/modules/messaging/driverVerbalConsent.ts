import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DRIVER_CALLS_QUESTION,
  DRIVER_TEXT_CONSENT,
  DRIVER_VERBAL_CALLS_CONSENT,
  driverTextVerbalScript,
  newestContactFacts,
  normalisePhone,
  type ContactChannel,
  type ContactChannelView,
  type ContactConsentFact,
  type DriverContactConsentView,
  type RecordVerbalConsentRequest,
} from "@silvicom/shared";
import { writeAudit } from "../../lib/audit.js";
import { redactNumber } from "../../lib/sms.js";
import { recordDriverContactConsent } from "./driverContactConsents.js";
import { driverNumberState, stopNumberForOffice, type DriverLineTexter } from "./driverLine.js";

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

export type VerbalConsentRefusal = "unknown_driver" | "no_phone" | "stopped";

export async function driverPhone(admin: SupabaseClient, orgId: string, driverId: string): Promise<{ found: boolean; phone: string | null }> {
  const { data, error } = await admin.from("drivers").select("id, phone").eq("org_id", orgId).eq("id", driverId).maybeSingle();
  if (error) throw new Error(`drivers: ${error.message}`);
  const row = data as { id: string; phone: string | null } | null;
  return { found: !!row, phone: row ? normalisePhone(row.phone) : null };
}

const viewOf = (f: ContactConsentFact | undefined): ContactChannelView =>
  f ? { state: f.state, at: f.recordedAt, method: f.method } : { state: "none", at: null, method: null };

/** The driver page's view: each channel's newest fact, and whether the number said STOP. Null for another carrier's driver. */
export async function driverContactConsentView(admin: SupabaseClient, orgId: string, driverId: string): Promise<DriverContactConsentView | null> {
  const { found, phone } = await driverPhone(admin, orgId, driverId);
  if (!found) return null;
  const { data, error } = await admin.from("driver_contact_consents").select("channel, state, method, phone, recorded_at")
    .eq("org_id", orgId).eq("driver_id", driverId);
  if (error) throw new Error(`driver_contact_consents: ${error.message}`);
  const facts = ((data ?? []) as Array<{ channel: ContactChannel; state: ContactConsentFact["state"]; method: ContactConsentFact["method"]; phone: string; recorded_at: string }>)
    .map((r): ContactConsentFact => ({ channel: r.channel, state: r.state, method: r.method, phone: r.phone, recordedAt: r.recorded_at }));
  const newest = newestContactFacts(facts);
  const lineStopped = phone ? (await driverNumberState(admin, orgId, phone)) === "stopped" : false;
  return { phone, texts: viewOf(newest.get("texts")), calls: viewOf(newest.get("calls")), lineStopped };
}

/** The words a verbal grant stores: what was read, then what the office confirmed. */
export function verbalWords(channel: ContactChannel, carrier: string, siteHost: string): { words: string; version: string } {
  return channel === "texts"
    ? { words: `${driverTextVerbalScript(carrier, siteHost)}\n\n${DRIVER_TEXT_CONSENT.text}`, version: DRIVER_TEXT_CONSENT.version }
    : { words: `${DRIVER_CALLS_QUESTION}\n\n${DRIVER_VERBAL_CALLS_CONSENT.text}`, version: DRIVER_VERBAL_CALLS_CONSENT.version };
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
  if (body.texts && (await driverNumberState(admin, ctx.orgId, phone)) === "stopped") return { ok: false, reason: "stopped" };

  const channels = (["texts", "calls"] as const).filter((c) => body[c]);
  for (const channel of channels) {
    const { words, version } = verbalWords(channel, ctx.carrier, ctx.siteHost);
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
  return { ok: true, view: (await driverContactConsentView(admin, ctx.orgId, driverId))! };
}

/**
 * "They asked us to stop" (B4; D-ORC73, FCC 26-67 "any reasonable means"): the driver told a person. One `office`
 * revocation per channel named, with what they said and who heard it, written even when the newest fact is already
 * a revocation (the office's hearing it is its own fact). A texts stop also stops the number on the line, so the
 * line refuses to text it until the driver's own START — the office cannot lift what it records here.
 */
export async function recordOfficeStop(
  admin: SupabaseClient,
  ctx: { orgId: string; actorId: string; now: Date },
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
  return { ok: true, view: (await driverContactConsentView(admin, ctx.orgId, driverId))! };
}
