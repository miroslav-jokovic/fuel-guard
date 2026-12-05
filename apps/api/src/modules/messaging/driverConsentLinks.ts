import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DRIVER_CONSENT_FORM_VERSION,
  DRIVER_CONSENT_LINK_DAYS,
  DRIVER_CONSENT_LINK_TOKEN,
  driverConsentFormWords,
  driverConsentGrantWords,
  driverConsentLinkPath,
  type DriverConsentFormView,
  type DriverConsentLinkView,
  type SignDriverConsentRequest,
} from "@silvicom/shared";
import { writeAudit } from "../../lib/audit.js";
import { redactNumber } from "../../lib/sms.js";
import { driverPhone } from "./driverVerbalConsent.js";

/**
 * The signed consent form's links (ORC-CN1, D-ORC80; table 0718). The office makes a link on the driver's page and
 * hands it over; the driver opens it on their phone, ticks texts and/or calls, types their name and signs. Signing is
 * one database transaction (`sign_driver_consent_link`): the link's stamp and one `web_form` grant per ticked box,
 * with the signer's IP and browser (the ESIGN Act's record), never one without the other.
 *
 * ── WHAT SIGNING DOES NOT DO ────────────────────────────────────────────────────────────────────────
 * It does not tell the driver line the number agreed (`texter.agree`), unlike the verbal button. The line texts from
 * +1 877 503 0525, whose filing names the spoken script only; a form grant may be used for texts only from the number
 * whose filing names the form (D-ORC93, CN2's third number). Teaching the line which number a consent came through is
 * its own step. Until then a form grant is recorded evidence and texts nobody — the honest state, not a gap.
 *
 * ── HOW THE LINK REACHES THE DRIVER ─────────────────────────────────────────────────────────────────
 * The office copies it (or reads it out, or shows it on a screen). It is NOT texted: a driver without a texts grant
 * may not be texted, and asking for one by text is the message the grant exists to permit.
 *
 * The token is minted here: 18 random bytes, base64url, only its sha256 kept — the training and applicant links' rule
 * (messaging may not import training's helper; this is the same two lines, not a second rule).
 *
 * Office calls are org-scoped (the service role bypasses RLS). The public calls are scoped by the token: the link row
 * names its org, and every read after it filters on that org.
 */

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export type ConsentLinkRefusal = "unknown_driver" | "no_phone";
export type ConsentFormRefusal = { status: number; code: string; message: string };

const GONE: ConsentFormRefusal = { status: 404, code: "link_not_found", message: "This link does not work. Ask the office for a new one." };
const REPLACED: ConsentFormRefusal = { status: 410, code: "link_replaced", message: "The office has made a newer link for you. Ask them for it." };
const EXPIRED: ConsentFormRefusal = { status: 410, code: "link_expired", message: "This link has expired. Ask the office for a new one." };
const SIGNED: ConsentFormRefusal = { status: 409, code: "already_signed", message: "You have already signed this form." };

interface LinkRow {
  id: string;
  org_id: string;
  driver_id: string;
  phone: string;
  expires_at: string;
  opened_at: string | null;
  signed_at: string | null;
  revoked_at: string | null;
}
const LINK_COLS = "id, org_id, driver_id, phone, expires_at, opened_at, signed_at, revoked_at";

/** The office makes a link for a driver. An open link they already hold is replaced: one live link per driver (0718). */
export async function makeConsentLink(
  admin: SupabaseClient,
  ctx: { orgId: string; actorId: string; webAppUrl: string; now: Date },
  driverId: string,
): Promise<{ ok: true; view: DriverConsentLinkView; linkId: string } | { ok: false; reason: ConsentLinkRefusal }> {
  const { found, phone } = await driverPhone(admin, ctx.orgId, driverId);
  if (!found) return { ok: false, reason: "unknown_driver" };
  if (!phone) return { ok: false, reason: "no_phone" };

  const revoked = await admin.from("driver_consent_links").update({ revoked_at: ctx.now.toISOString() })
    .eq("org_id", ctx.orgId).eq("driver_id", driverId).is("signed_at", null).is("revoked_at", null);
  if (revoked.error) throw new Error(`driver_consent_links: ${revoked.error.message}`);

  const token = randomBytes(18).toString("base64url");
  const expiresAt = new Date(ctx.now.getTime() + DRIVER_CONSENT_LINK_DAYS * 86_400_000).toISOString();
  const { data, error } = await admin.from("driver_consent_links").insert({
    org_id: ctx.orgId, driver_id: driverId, phone, token_hash: hashToken(token), created_by: ctx.actorId,
    created_at: ctx.now.toISOString(), expires_at: expiresAt,
  }).select("id").single();
  if (error) throw new Error(`driver_consent_links: ${error.message}`);

  await writeAudit(admin, {
    orgId: ctx.orgId, actorId: ctx.actorId, action: "driver_consent.link_made", entity: "drivers", entityId: driverId,
    meta: { linkId: (data as { id: string }).id, phone: redactNumber(phone) },
  });
  return { ok: true, view: { url: `${ctx.webAppUrl.replace(/\/+$/, "")}${driverConsentLinkPath(token)}`, expiresAt }, linkId: (data as { id: string }).id };
}

async function linkOf(admin: SupabaseClient, token: string): Promise<LinkRow | null> {
  if (!DRIVER_CONSENT_LINK_TOKEN.test(token)) return null;
  const { data, error } = await admin.from("driver_consent_links").select(LINK_COLS).eq("token_hash", hashToken(token)).maybeSingle();
  if (error) throw new Error(`driver_consent_links: ${error.message}`);
  return data as LinkRow | null;
}

async function agreedOn(admin: SupabaseClient, link: LinkRow): Promise<{ texts: boolean; calls: boolean }> {
  const { data, error } = await admin.from("driver_contact_consents").select("channel")
    .eq("org_id", link.org_id).eq("source_ref", `driver_consent_link:${link.id}`);
  if (error) throw new Error(`driver_contact_consents: ${error.message}`);
  const channels = new Set(((data ?? []) as Array<{ channel: string }>).map((r) => r.channel));
  return { texts: channels.has("texts"), calls: channels.has("calls") };
}

async function firstName(admin: SupabaseClient, link: LinkRow): Promise<string> {
  const { data, error } = await admin.from("drivers").select("full_name").eq("org_id", link.org_id).eq("id", link.driver_id).maybeSingle();
  if (error) throw new Error(`drivers: ${error.message}`);
  return (((data as { full_name: string | null } | null)?.full_name ?? "").trim().split(/\s+/)[0] ?? "");
}

/** What the form shows. A signed link shows what was signed; opening an unsigned one stamps `opened_at` once. */
export async function consentFormView(
  admin: SupabaseClient,
  token: string,
  carrierName: (admin: SupabaseClient, orgId: string) => Promise<string>,
  now: Date,
): Promise<DriverConsentFormView | ConsentFormRefusal> {
  const link = await linkOf(admin, token);
  if (!link) return GONE;
  if (link.revoked_at) return REPLACED;
  if (!link.signed_at && new Date(link.expires_at).getTime() <= now.getTime()) return EXPIRED;
  if (!link.signed_at && !link.opened_at) {
    const { error } = await admin.from("driver_consent_links").update({ opened_at: now.toISOString() })
      .eq("org_id", link.org_id).eq("id", link.id).is("opened_at", null);
    if (error) throw new Error(`driver_consent_links: ${error.message}`);
  }
  const carrier = await carrierName(admin, link.org_id);
  return {
    carrier,
    firstName: await firstName(admin, link),
    phoneLast4: link.phone.slice(-4),
    words: driverConsentFormWords(carrier, link.phone),
    version: DRIVER_CONSENT_FORM_VERSION,
    signedAt: link.signed_at,
    agreed: link.signed_at ? await agreedOn(admin, link) : null,
  };
}

const SIGN_REFUSALS: Record<string, ConsentFormRefusal> = { DL020: GONE, DL021: REPLACED, DL022: SIGNED, DL023: EXPIRED };

/** The driver signs. The words stored are the words the form showed, for this carrier and this link's number. */
export async function signConsentLink(
  admin: SupabaseClient,
  token: string,
  body: SignDriverConsentRequest,
  ctx: { ip: string; userAgent: string | null },
  carrierName: (admin: SupabaseClient, orgId: string) => Promise<string>,
  now: Date,
): Promise<DriverConsentFormView | ConsentFormRefusal> {
  const link = await linkOf(admin, token);
  if (!link) return GONE;
  const words = driverConsentFormWords(await carrierName(admin, link.org_id), link.phone);
  const grants = (["texts", "calls"] as const).filter((c) => body[c]).map((channel) => ({
    channel, words: driverConsentGrantWords(words[channel], words.terms),
  }));
  const { error } = await admin.rpc("sign_driver_consent_link", {
    p_token_hash: hashToken(token), p_signed_name: body.signedName, p_ip: ctx.ip,
    p_user_agent: ctx.userAgent ? ctx.userAgent.slice(0, 1000) : null, p_grants: grants, p_version: DRIVER_CONSENT_FORM_VERSION,
  });
  if (error) {
    const refusal = SIGN_REFUSALS[(error as { code?: string }).code ?? ""];
    if (refusal) return refusal;
    throw new Error(`sign_driver_consent_link: ${error.message}`);
  }
  await writeAudit(admin, {
    orgId: link.org_id, actorId: null, action: "driver_consent.form_signed", entity: "drivers", entityId: link.driver_id,
    meta: { linkId: link.id, channels: grants.map((g) => g.channel), phone: redactNumber(link.phone) },
  });
  return consentFormView(admin, token, carrierName, now);
}

export const isConsentFormRefusal = (x: unknown): x is ConsentFormRefusal =>
  typeof x === "object" && x !== null && "status" in x && "code" in x;
