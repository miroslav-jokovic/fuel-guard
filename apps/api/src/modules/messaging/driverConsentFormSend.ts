import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DRIVER_CONSENT_FORM_EMAIL_TEMPLATE,
  driverConsentFormEmail,
  driverConsentFormEmailKey,
  driverConsentFormState,
  driverConsentFormStatus,
  driverEmailCutOff,
  normalisePhone,
  planDriverConsentBulk,
  type DriverConsentBulkPlan,
  type DriverConsentBulkScope,
  type DriverConsentBulkResult,
  type DriverConsentFormState,
  type DriverConsentLinkFacts,
  type DriverEmailSource,
} from "@silvicom/shared";
import type { Env } from "../../env.js";
import { writeAudit } from "../../lib/audit.js";
import { sendEmail } from "../../lib/mailer.js";
import { recordEmailSend } from "./communicationsSenders.js";
import { readDriverContactConsents } from "./driverContactConsents.js";
import { makeConsentLink } from "./driverConsentLinks.js";

/**
 * Sending the signed consent form (ORC-CN1b; D-ORC80, ruled by the owner: "send the link to ALL drivers to sign, like
 * the applicant signing"). CN1 shipped the link as a copy button; this is the send — one driver from the consent
 * panel, or every active driver who has not signed, from the driver list.
 *
 * ── EMAIL, NEVER A TEXT ─────────────────────────────────────────────────────────────────────────────
 * By email through the mailer every driver email already goes through (`lib/mailer.ts`, as training's links). Not by
 * text: a driver without a texts yes may not be texted, and asking for one by text is the message the grant permits.
 * A driver with no email is skipped and NAMED, so the office can add it or hand the link over by the copy button.
 *
 * ── EVIDENCE OF EVERY SEND ──────────────────────────────────────────────────────────────────────────
 * Each send makes a NEW link (the open one is replaced, 0718's one-live-link rule), and writes, append-only:
 * the communications ledger row keyed to that link (`email:driver_consent_link:<linkId>`, 0694; `redactLinks` keeps
 * the site and drops the token from the stored body), with its `sent` or `failed` event, and an audit row naming the link. The status a driver is in
 * (`driverConsentFormStatus`) is read back from those rows and the link's own stamps — never stored twice.
 *
 * Every query filters on `org_id`: the service role bypasses RLS.
 */

export interface FormSendCtx {
  orgId: string;
  actorId: string;
  carrier: string;
  webAppUrl: string;
  now: Date;
}

export type FormSendRefusal = "unknown_driver" | "no_phone" | "no_email";
export type FormSendResult =
  | { ok: true; state: DriverConsentFormState }
  | { ok: false; reason: FormSendRefusal }
  /** ORC-CN1d: lane Orange's rule says the address looks cut off; `detail` is its sentence and where to fix it. */
  | { ok: false; reason: "email_cut_off" | "send_failed"; detail: string };

/** `.in()` lists are chunked: a 16 KB URL is what took the follow-ups desk down (12-03). */
const CHUNK = 100;
const chunks = <T>(xs: readonly T[]): T[][] => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));

interface DriverRow {
  id: string;
  full_name: string | null;
  email: string | null;
  /** Who wrote `email` (0723, D-ORC114): a 28-character address the office typed is mailed. */
  email_source: DriverEmailSource | null;
  phone: string | null;
}

async function driverRow(admin: SupabaseClient, orgId: string, driverId: string): Promise<DriverRow | null> {
  const { data, error } = await admin.from("drivers").select("id, full_name, email, email_source, phone").eq("org_id", orgId).eq("id", driverId).maybeSingle();
  if (error) throw new Error(`drivers: ${error.message}`);
  return data as DriverRow | null;
}

/** Email one driver a new link to the form. A link they hold is replaced. */
export async function emailConsentForm(admin: SupabaseClient, env: Env, ctx: FormSendCtx, driverId: string): Promise<FormSendResult> {
  const d = await driverRow(admin, ctx.orgId, driverId);
  if (!d) return { ok: false, reason: "unknown_driver" };
  const to = d.email?.trim() ?? "";
  // Refused BEFORE a link is made: a driver with no email keeps the link they hold.
  if (!to) return { ok: false, reason: "no_email" };
  // ORC-CN1d: nor to an address lane Orange's rule says is cut off ("gmail.co", a full 28-character McLeod value) —
  // it would bounce, and the driver would never see the form.
  const cutOff = driverEmailCutOff(to, d.email_source);
  if (cutOff) return { ok: false, reason: "email_cut_off", detail: cutOff };
  const made = await makeConsentLink(admin, { orgId: ctx.orgId, actorId: ctx.actorId, webAppUrl: ctx.webAppUrl, now: ctx.now }, driverId);
  if (!made.ok) return made;

  const mail = driverConsentFormEmail(ctx.carrier, (d.full_name ?? "").trim().split(/\s+/)[0] ?? "", made.view.url);
  const r = await sendEmail(env, { to: [to], ...mail });
  await recordEmailSend(admin, {
    orgId: ctx.orgId, driverId, to, subject: mail.subject, text: mail.text, ok: r.ok, templateKey: DRIVER_CONSENT_FORM_EMAIL_TEMPLATE,
    dedupKey: driverConsentFormEmailKey(made.linkId), actorId: ctx.actorId,
  });
  await writeAudit(admin, {
    orgId: ctx.orgId, actorId: ctx.actorId, action: r.ok ? "driver_consent.form_emailed" : "driver_consent.form_email_failed",
    entity: "drivers", entityId: driverId, meta: { linkId: made.linkId, ...(r.ok ? {} : { detail: r.detail ?? null }) },
  });
  if (!r.ok) return { ok: false, reason: "send_failed", detail: r.detail ?? "The mail provider refused it." };
  const link = (await consentFormFacts(admin, ctx.orgId, [driverId])).get(driverId) ?? null;
  return { ok: true, state: driverConsentFormState(link, ctx.now) };
}

/**
 * Each driver's NEWEST link and the email that carried it. A replaced link is never the newest (its successor is),
 * so the newest is the one the driver can use or could have used.
 */
export async function consentFormFacts(admin: SupabaseClient, orgId: string, driverIds: readonly string[]): Promise<Map<string, DriverConsentLinkFacts>> {
  const newest = new Map<string, { id: string; created_at: string; expires_at: string; opened_at: string | null; signed_at: string | null }>();
  for (const ids of chunks(driverIds)) {
    const { data, error } = await admin.from("driver_consent_links").select("id, driver_id, created_at, expires_at, opened_at, signed_at")
      .eq("org_id", orgId).in("driver_id", ids).order("created_at", { ascending: false });
    if (error) throw new Error(`driver_consent_links: ${error.message}`);
    for (const l of (data ?? []) as Array<{ id: string; driver_id: string; created_at: string; expires_at: string; opened_at: string | null; signed_at: string | null }>) {
      if (!newest.has(l.driver_id)) newest.set(l.driver_id, l);
    }
  }
  const byKey = new Map<string, { id: string; to: string; at: string }>();
  for (const keys of chunks([...newest.values()].map((l) => driverConsentFormEmailKey(l.id)))) {
    const { data, error } = await admin.from("communications").select("id, dedup_key, counterpart_address, occurred_at").eq("org_id", orgId).in("dedup_key", keys);
    if (error) throw new Error(`communications: ${error.message}`);
    for (const c of (data ?? []) as Array<{ id: string; dedup_key: string; counterpart_address: string | null; occurred_at: string }>) {
      byKey.set(c.dedup_key, { id: c.id, to: c.counterpart_address ?? "", at: c.occurred_at });
    }
  }
  const failed = new Set<string>();
  for (const ids of chunks([...byKey.values()].map((c) => c.id))) {
    const { data, error } = await admin.from("communication_events").select("communication_id").eq("org_id", orgId).in("communication_id", ids).eq("kind", "failed");
    if (error) throw new Error(`communication_events: ${error.message}`);
    for (const e of (data ?? []) as Array<{ communication_id: string }>) failed.add(e.communication_id);
  }
  const out = new Map<string, DriverConsentLinkFacts>();
  for (const [driverId, l] of newest) {
    const c = byKey.get(driverConsentFormEmailKey(l.id));
    out.set(driverId, {
      createdAt: l.created_at, expiresAt: l.expires_at, openedAt: l.opened_at, signedAt: l.signed_at,
      email: c ? { to: c.to, at: c.at, ok: !failed.has(c.id) } : null,
    });
  }
  return out;
}

/** The form's state for the driver's consent panel. */
export async function consentFormStateOf(admin: SupabaseClient, orgId: string, driverId: string, now: Date): Promise<DriverConsentFormState | null> {
  const d = await driverRow(admin, orgId, driverId);
  if (!d) return null;
  const link = (await consentFormFacts(admin, orgId, [driverId])).get(driverId) ?? null;
  return driverConsentFormState(link, now);
}

interface RosterRow extends DriverRow {
  status: string;
  archived_at: string | null;
}

/**
 * A driver who drives for us now: `active` AND not archived. Archiving (0235) hides a driver from the roster and
 * leaves `status` alone, so `status` by itself would email somebody the office already put away.
 */
const isCurrent = (d: RosterRow): boolean => d.status === "active" && d.archived_at === null;

/** The drivers a scope names: every current one, or the ticked ones (chunked) whatever their standing — the plan names the rest. */
async function scopeDrivers(admin: SupabaseClient, orgId: string, scope: DriverConsentBulkScope): Promise<RosterRow[]> {
  const cols = "id, full_name, email, email_source, phone, status, archived_at";
  if (scope.scope === "unsigned") {
    const { data, error } = await admin.from("drivers").select(cols).eq("org_id", orgId).eq("status", "active").is("archived_at", null).order("full_name");
    if (error) throw new Error(`drivers: ${error.message}`);
    return (data ?? []) as RosterRow[];
  }
  const rows: RosterRow[] = [];
  for (const ids of chunks([...new Set(scope.driverIds)])) {
    const { data, error } = await admin.from("drivers").select(cols).eq("org_id", orgId).in("id", ids);
    if (error) throw new Error(`drivers: ${error.message}`);
    rows.push(...((data ?? []) as RosterRow[]));
  }
  return rows.sort((a, b) => (a.full_name ?? "").localeCompare(b.full_name ?? ""));
}

/** Who a bulk send would reach, and who it would skip — what the office sees before pressing Send. */
export async function planConsentFormBulk(admin: SupabaseClient, orgId: string, now: Date, scope: DriverConsentBulkScope): Promise<DriverConsentBulkPlan> {
  const drivers = await scopeDrivers(admin, orgId, scope);
  const ids = drivers.map((d) => d.id);
  const [facts, grants] = await Promise.all([consentFormFacts(admin, orgId, ids), readDriverContactConsents(admin, orgId, ids)]);
  return planDriverConsentBulk(drivers.map((d) => {
    const g = grants.get(d.id)!;
    return {
      driverId: d.id, name: d.full_name?.trim() || "Unnamed driver", active: isCurrent(d), email: d.email, emailSource: d.email_source,
      hasPhone: normalisePhone(d.phone) !== null, status: driverConsentFormStatus(facts.get(d.id) ?? null, now),
      agreed: g.texts === "granted" || g.calls === "granted", // D-ORC121: the attested company drivers are not asked again
    };
  }));
}

/** Sends at once: enough to finish ~200 drivers in seconds, few enough not to look like a burst to the mail provider. */
const POOL = 4;

/** Email every driver the plan says to, a few at a time. The plan is read again here; only the scope comes from the client. */
export async function sendConsentFormBulk(admin: SupabaseClient, env: Env, ctx: FormSendCtx, scope: DriverConsentBulkScope): Promise<DriverConsentBulkResult> {
  const plan = await planConsentFormBulk(admin, ctx.orgId, ctx.now, scope);
  const result: DriverConsentBulkResult = { sent: 0, failed: [], notActive: plan.notActive, withoutEmail: plan.withoutEmail, emailCutOff: plan.emailCutOff, withoutPhone: plan.withoutPhone };
  const queue = [...plan.toSend];
  const worker = async () => {
    for (let who = queue.shift(); who; who = queue.shift()) {
      try {
        const r = await emailConsentForm(admin, env, ctx, who.driverId);
        if (r.ok) result.sent += 1;
        else result.failed.push({ ...who, detail: "detail" in r ? r.detail : r.reason });
      } catch (e) {
        result.failed.push({ ...who, detail: e instanceof Error ? e.message : String(e) });
      }
    }
  };
  await Promise.all(Array.from({ length: POOL }, worker));
  return result;
}
