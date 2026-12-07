import type { SupabaseClient } from "@supabase/supabase-js";
import {
  contactConsentNow,
  SMS_START_WORDS_VERSION,
  type ContactChannel,
  type ContactConsentFact,
  type ContactConsentMethod,
  type ContactConsentNow,
  type ContactConsentState,
} from "@silvicom/shared";

/**
 * A driver's consent to texts and to automated calls (OPERATIONS-ORCHESTRATOR-PLAN D-ORC72b, ORC-CN0; table
 * `driver_contact_consents`, 0713). The one reader and the one writer: the portal (CN1), the verbal button and the
 * owner's attestation (D-ORC121, `recordDriverContactConsents`) record grants here; the driver line's STOP and START
 * record through `answerLineStopOrStart`; the call channel (lane V) asks `readDriverContactConsents` for a
 * calls grant before it dials (D-ORC72e).
 *
 * Append-only: the table's trigger refuses an edit (DC010) and a removal (DC011) for every role, so a revocation
 * is a NEW row and the newest per channel decides (`contactConsentNow`, shared).
 *
 * Every office read is org-scoped: the service role bypasses RLS. The STOP/START path is NOT, on purpose, as
 * the line's own `driver_text_numbers` update is not: the message names a number and no carrier.
 */

interface ConsentRow {
  org_id: string;
  driver_id: string;
  phone: string;
  channel: ContactChannel;
  state: ContactConsentState;
  method: ContactConsentMethod;
  recorded_at: string;
}

const COLUMNS = "org_id, driver_id, phone, channel, state, method, recorded_at";
const CHUNK = 200;

const asFact = (r: ConsentRow): ContactConsentFact => ({ channel: r.channel, state: r.state, method: r.method, phone: r.phone, recordedAt: r.recorded_at });

/**
 * Each asked driver's consent now. Every asked id is in the map (`none` on both channels when never asked).
 * A read error THROWS: a send that cannot tell whether the driver agreed must not guess "yes".
 */
export async function readDriverContactConsents(admin: SupabaseClient, orgId: string, driverIds: readonly string[]): Promise<Map<string, ContactConsentNow>> {
  const facts = new Map<string, ContactConsentFact[]>();
  const ids = [...new Set(driverIds)];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await admin.from("driver_contact_consents").select(COLUMNS).eq("org_id", orgId).in("driver_id", ids.slice(i, i + CHUNK));
    if (error) throw new Error(`driver_contact_consents: ${error.message}`);
    for (const r of (data ?? []) as ConsentRow[]) facts.set(r.driver_id, [...(facts.get(r.driver_id) ?? []), asFact(r)]);
  }
  return new Map(ids.map((id) => [id, contactConsentNow(facts.get(id) ?? [])]));
}

export interface ContactConsentRecord {
  orgId: string;
  driverId: string;
  phone: string;
  channel: ContactChannel;
  state: ContactConsentState;
  method: ContactConsentMethod;
  /** The exact words shown or read (a grant), or what the driver said or did (a revocation). */
  words: string;
  wordsVersion: string | null;
  recordedBy: string | null;
  ip?: string | null;
  userAgent?: string | null;
  sourceRef?: string | null;
  at: string;
}

const rowOf = (f: ContactConsentRecord) => ({
  org_id: f.orgId, driver_id: f.driverId, phone: f.phone, channel: f.channel, state: f.state, method: f.method,
  words: f.words, words_version: f.wordsVersion, recorded_by: f.recordedBy, ip: f.ip ?? null, user_agent: f.userAgent ?? null,
  source_ref: f.sourceRef ?? null, recorded_at: f.at,
});

/** Records one fact. The table's CHECKs refuse a method that cannot say what `state` says (0713). */
export async function recordDriverContactConsent(admin: SupabaseClient, f: ContactConsentRecord): Promise<void> {
  const { error } = await admin.from("driver_contact_consents").insert(rowOf(f));
  if (error) throw new Error(`driver_contact_consents: ${error.message}`);
}

/**
 * Records many facts in ONE insert — the owner's attestation writes two per company driver (D-ORC121), ~400 rows,
 * and one statement means they all stand or none do (a CHECK refusing one refuses the batch).
 */
export async function recordDriverContactConsents(admin: SupabaseClient, facts: readonly ContactConsentRecord[]): Promise<void> {
  if (facts.length === 0) return;
  const { error } = await admin.from("driver_contact_consents").insert(facts.map(rowOf));
  if (error) throw new Error(`driver_contact_consents: ${error.message}`);
}

/**
 * A STOP or START on the driver line, for the consent record (D-ORC72c: both records move until the line's
 * reader moves here). STOP revokes texts for every (carrier, driver) whose standing texts grant names this
 * number; START restores texts only where the newest fact is a STOP's revocation — a revocation the driver gave
 * the office or in the app is not lifted by a text, as `categoriesStartLifts` treats the opt-outs.
 * Returns how many facts it wrote. Calls are untouched: a text's STOP speaks for texts (0713's CHECK).
 */
export async function answerLineStopOrStart(admin: SupabaseClient, phone: string, stop: boolean, body: string, at: string, sourceRef: string | null, stopMethod: "sms_stop" | "reply" = "sms_stop"): Promise<number> {
  const { data, error } = await admin.from("driver_contact_consents").select(COLUMNS).eq("phone", phone).eq("channel", "texts");
  if (error) throw new Error(`driver_contact_consents: ${error.message}`);
  const byDriver = new Map<string, ConsentRow[]>();
  for (const r of (data ?? []) as ConsentRow[]) {
    const key = `${r.org_id}:${r.driver_id}`;
    byDriver.set(key, [...(byDriver.get(key) ?? []), r]);
  }
  let written = 0;
  for (const rows of byDriver.values()) {
    const newest = rows.reduce((a, b) => (Date.parse(b.recorded_at) > Date.parse(a.recorded_at) ? b : a));
    const due = stop ? newest.state === "granted" : newest.state === "revoked" && (newest.method === "sms_stop" || newest.method === "reply"); // the driver's own word on the line, either way (B4)
    if (!due) continue;
    await recordDriverContactConsent(admin, {
      orgId: newest.org_id, driverId: newest.driver_id, phone, channel: "texts",
      state: stop ? "revoked" : "granted", method: stop ? stopMethod : "sms_start",
      words: body.trim().slice(0, 4000) || (stop ? "STOP" : "START"), wordsVersion: stop ? null : SMS_START_WORDS_VERSION,
      recordedBy: null, sourceRef, at,
    });
    written += 1;
  }
  return written;
}
