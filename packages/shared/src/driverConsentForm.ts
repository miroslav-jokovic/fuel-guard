import { z } from "zod";
import { escapeEmailHtml, type RenderedEmail } from "./email.js";
import { recordId } from "./recordId.js";
import { driverEmailProblem, driverEmailProblemText, type DriverEmailSource } from "./driverEmail.js";

// ─── The signed consent form (ORC-CN1; D-ORC56, D-ORC80, D-ORC81, D-ORC93) ─────────────────────────────────────────
//
// One private link per driver, opened on their phone: the full terms and two separate, UNTICKED boxes — texts and
// automated calls — a typed name, and Sign. Each ticked box becomes its own `driver_contact_consents` grant (0713,
// method `web_form`) with the exact words below, so a texts yes can never be read as covering a call (D-ORC72e).
//
// ⚠ A form grant lets nobody text the driver from +1 877 503 0525: that filing names the spoken script only. Texts
// under a form grant go from the number whose filing names the form (D-ORC93, the CN2 filing) — the line's next step.

/** The form's wording. Changing a word means a new version: old grants keep the words they were given in. */
export const DRIVER_CONSENT_FORM_VERSION = "driver-consent-form-2026-12-04";

/** Days a link stays open. Long enough for a driver on a two-week run; a new link replaces an open one anyway. */
export const DRIVER_CONSENT_LINK_DAYS = 30;

/** The path the driver opens. The token is the credential (144 bits, only its hash is kept — 0718). */
export const driverConsentLinkPath = (token: string): string => `/consent/${token}`;

/** A link token as it can appear in a URL: 18 random bytes, base64url (the training and applicant links' shape). */
export const DRIVER_CONSENT_LINK_TOKEN = /^[A-Za-z0-9_-]{24}$/;

const last4 = (phone: string): string => phone.replace(/\D/g, "").slice(-4);

/**
 * The exact words of each box, for a carrier and the number the link is for. These ARE the grant's `words`: what is
 * shown is what is stored. The shared terms line is part of both, because both were signed under it.
 */
export function driverConsentFormWords(carrier: string, phone: string): { texts: string; calls: string; terms: string } {
  const who = carrier.trim() || "my carrier";
  const n = last4(phone);
  const terms =
    `Saying yes is not a condition of my job. I can say yes to one, both or neither, and change my mind at any time.`;
  return {
    texts:
      `Text me at the number ending ${n} about my work for ${who}: safety training, reminders about my truck such as `
      + `idling, and safety notices such as low tire pressure. Message frequency varies. Message and data rates may `
      + `apply. Reply STOP to end, HELP for help.`,
    calls:
      `Call me at the number ending ${n} with an automated assistant (a computer voice) about the same things for `
      + `${who}. I can say "stop calling" on any call.`,
    terms,
  };
}

/** The words a grant stores for one box: the box, then the terms it was signed under. */
export const driverConsentGrantWords = (box: string, terms: string): string => `${box}\n\n${terms}`;

/** What the driver sends. Two answers, never one; at least one yes — "no to both" is closing the page. */
export const signDriverConsentSchema = z
  .object({
    texts: z.boolean(),
    calls: z.boolean(),
    signedName: z.string().trim().min(2, "Type your full name").max(200),
  })
  .refine((b) => b.texts || b.calls, { message: "Tick what you agree to, or close this page" });
export type SignDriverConsentRequest = z.infer<typeof signDriverConsentSchema>;

/** `GET /api/public/driver-consent/:token` — what the form shows. */
export interface DriverConsentFormView {
  carrier: string;
  firstName: string;
  /** The last four digits of the number the form asks about. */
  phoneLast4: string;
  words: { texts: string; calls: string; terms: string };
  version: string;
  /** Set once signed: the page shows the confirmation instead of the form. */
  signedAt: string | null;
  /** What was agreed, once signed — read from the grants, never stored twice. */
  agreed: { texts: boolean; calls: boolean } | null;
}

/** `POST /api/driver-consent/:driverId/link` — the office's copy of the link. The token exists only in this answer. */
export interface DriverConsentLinkView {
  url: string;
  expiresAt: string;
}

// ─── Sending the form (ORC-CN1b; D-ORC80: "send the link to ALL drivers to sign, like the applicant signing") ──────
//
// The office sends the link by EMAIL — one driver from the consent panel, or every active driver who has not signed
// from the driver list. Never by text: a driver without a texts yes may not be texted, and asking for one by text is
// the message the grant exists to permit. Every send is a row in the communications ledger (append-only, 0694),
// keyed to the link (`email:driver_consent_link:<linkId>`), and an audit row; the status below is read from those
// rows and the link's own stamps (0718), never stored a second time.

/** The ledger's template key for the form's email. */
export const DRIVER_CONSENT_FORM_EMAIL_TEMPLATE = "consent.form_email";

/** The ledger key of the email that carried one link: one link, at most one email (a re-send makes a new link). */
export const driverConsentFormEmailKey = (linkId: string): string => `email:driver_consent_link:${linkId}`;

/**
 * Where a driver's form stands, newest link first:
 *   · `not_sent` — no link ever made; `made` — a link was made and copied by hand, never emailed;
 *   · `send_failed` — the email to the newest link was refused by the mail provider (send again);
 *   · `sent` — emailed, not opened yet; `opened` — the driver opened it, not signed yet;
 *   · `signed`; `expired` — the newest link ran out unsigned (send again).
 * A replaced link is never the newest one, so "replaced" is not a state a driver is in.
 */
export const DRIVER_CONSENT_FORM_STATUSES = ["not_sent", "made", "send_failed", "sent", "opened", "signed", "expired"] as const;
export type DriverConsentFormStatus = (typeof DRIVER_CONSENT_FORM_STATUSES)[number];

export const DRIVER_CONSENT_FORM_STATUS_LABELS: Record<DriverConsentFormStatus, string> = {
  not_sent: "Not sent",
  made: "Link made, not emailed",
  send_failed: "Email not sent",
  sent: "Emailed, not opened",
  opened: "Opened, not signed",
  signed: "Signed",
  expired: "Link expired",
};

/** The newest link and the email that carried it, as the API reads them. */
export interface DriverConsentLinkFacts {
  createdAt: string;
  expiresAt: string;
  openedAt: string | null;
  signedAt: string | null;
  /** The email for this link: null = never emailed. */
  email: { to: string; at: string; ok: boolean } | null;
}

/** The status rule. Pure: signed beats everything, then expiry, then opened, then the email's own outcome. */
export function driverConsentFormStatus(link: DriverConsentLinkFacts | null, now: Date): DriverConsentFormStatus {
  if (!link) return "not_sent";
  if (link.signedAt) return "signed";
  if (Date.parse(link.expiresAt) <= now.getTime()) return "expired";
  if (link.openedAt) return "opened";
  if (!link.email) return "made";
  return link.email.ok ? "sent" : "send_failed";
}

/** The form's state on the driver's consent panel (`DriverContactConsentView.form`). */
export interface DriverConsentFormState {
  status: DriverConsentFormStatus;
  /** The address the newest link was emailed to, and when; null when never emailed. */
  sentTo: string | null;
  sentAt: string | null;
  openedAt: string | null;
  signedAt: string | null;
  expiresAt: string | null;
  /** The driver's email on the roster now — the Send button needs one. */
  email: string | null;
  /** Why that email must not be mailed (lane Orange's rule, `driverEmailCutOff`); null when it may. Send is off while set. */
  emailCutOff: string | null;
}

/**
 * The reason a present email must not be mailed, in the office's words, or null (ORC-CN1d). Lane Orange's rule
 * (`driverEmail.ts`, #3066) decides and words it; where to fix it is said by the screen that shows it (the bulk
 * preview's heading; the driver page is where it is fixed). `source` is `drivers.email_source` (0723) —
 * null until that column reaches production and its reader lands, which the rule reads as "not typed by the
 * office": the careful side, since a 28-character McLeod value is flagged rather than mailed.
 */
export function driverEmailCutOff(email: string | null | undefined, source: DriverEmailSource | null): string | null {
  const p = driverEmailProblem(email, source);
  return p && p.kind !== "missing" ? driverEmailProblemText(p) : null;
}

export function driverConsentFormState(link: DriverConsentLinkFacts | null, email: string | null, now: Date, source: DriverEmailSource | null = null): DriverConsentFormState {
  return {
    status: driverConsentFormStatus(link, now),
    sentTo: link?.email?.to ?? null,
    sentAt: link?.email?.at ?? null,
    openedAt: link?.openedAt ?? null,
    signedAt: link?.signedAt ?? null,
    expiresAt: link?.expiresAt ?? null,
    email,
    emailCutOff: driverEmailCutOff(email, source),
  };
}

/** One driver the bulk send names but does not send to, so the office can fix the roster or hand the link over. */
export interface DriverConsentSkip {
  driverId: string;
  name: string;
}

/**
 * Who a bulk send reaches (ORC-CN1b; the owner's 12-05 gap, ORC-CN1c: "select drivers, then send"). Two scopes, one
 * rule: `unsigned` is every ACTIVE driver; `selected` is the drivers ticked on the Drivers list, after its filters.
 * Within either, a driver is sent to only when their form is not signed and they do not already hold a live emailed
 * link (`sent`, `opened` — they have it; a per-driver re-send on the driver's page replaces it). Every driver not
 * sent to is counted or NAMED with the reason — not active, no mobile number, no email, an email that looks cut off
 * (lane Orange's rule, ORC-CN1d) — so the office can fix the roster or hand the link over. Pure.
 */
export interface DriverConsentBulkCandidate {
  driverId: string;
  name: string;
  active: boolean;
  email: string | null;
  /** `drivers.email_source` (0723); null until it is read. */
  emailSource: DriverEmailSource | null;
  hasPhone: boolean;
  status: DriverConsentFormStatus;
}
export interface DriverConsentBulkPlan {
  toSend: DriverConsentSkip[];
  /** Ticked but archived or inactive: a form is for a driver who drives for us now. Empty for `unsigned`. */
  notActive: DriverConsentSkip[];
  withoutEmail: DriverConsentSkip[];
  /** An email is on file but looks cut off: mail to it bounces. Each with the reason, fixed on the driver's page. */
  emailCutOff: DriverConsentCutOff[];
  withoutPhone: DriverConsentSkip[];
  /** Already emailed a live link, or signed: counted, not sent to again. */
  waiting: number;
  signed: number;
}

export interface DriverConsentCutOff extends DriverConsentSkip {
  reason: string;
}

export function planDriverConsentBulk(drivers: readonly DriverConsentBulkCandidate[]): DriverConsentBulkPlan {
  const plan: DriverConsentBulkPlan = { toSend: [], notActive: [], withoutEmail: [], emailCutOff: [], withoutPhone: [], waiting: 0, signed: 0 };
  for (const d of drivers) {
    const who = { driverId: d.driverId, name: d.name };
    if (!d.active) plan.notActive.push(who);
    else if (d.status === "signed") plan.signed += 1;
    else if (d.status === "sent" || d.status === "opened") plan.waiting += 1;
    else if (!d.hasPhone) plan.withoutPhone.push(who);
    else if (!d.email?.trim()) plan.withoutEmail.push(who);
    else {
      const reason = driverEmailCutOff(d.email, d.emailSource);
      if (reason) plan.emailCutOff.push({ ...who, reason });
      else plan.toSend.push(who);
    }
  }
  return plan;
}

/**
 * The most drivers one selected send takes. Above the active roster (~170) with room, and small enough that the
 * send — four emails at a time, in the request — finishes well inside the request's time.
 */
export const DRIVER_CONSENT_SELECT_MAX = 500;

/** `POST /api/driver-consent/forms/plan` and `/forms/send`: which drivers. The plan is always re-read on send. */
export const driverConsentBulkScopeSchema = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("unsigned") }).strict(),
  z.object({ scope: z.literal("selected"), driverIds: z.array(recordId()).min(1).max(DRIVER_CONSENT_SELECT_MAX) }).strict(),
]);
export type DriverConsentBulkScope = z.infer<typeof driverConsentBulkScopeSchema>;

/** `POST /api/driver-consent/forms/send` — what went, what did not, and who was skipped. */
export interface DriverConsentBulkResult {
  sent: number;
  failed: Array<DriverConsentSkip & { detail: string }>;
  notActive: DriverConsentSkip[];
  withoutEmail: DriverConsentSkip[];
  emailCutOff: DriverConsentCutOff[];
  withoutPhone: DriverConsentSkip[];
}

/** The email. Plain words; the link is the driver's own and opens the form that holds the full terms. */
export function driverConsentFormEmail(carrier: string, firstName: string, url: string): RenderedEmail {
  const hi = firstName.trim() || "there";
  const text =
    `Hi ${hi},\n\n${carrier} asks how we may contact you about your truck and your work: by text message, by automated ` +
    `call, both, or neither. It is your choice, and saying no changes nothing about your job.\n\n` +
    `Open your form and sign it (it takes a minute):\n${url}\n\n` +
    `The link is yours; please do not share it. It works for ${DRIVER_CONSENT_LINK_DAYS} days.\n`;
  const html =
    `<p>Hi ${escapeEmailHtml(hi)},</p><p>${escapeEmailHtml(carrier)} asks how we may contact you about your truck and your work: ` +
    `by text message, by automated call, both, or neither. It is your choice, and saying no changes nothing about your job.</p>` +
    `<p><a href="${escapeEmailHtml(url)}" style="display:inline-block;padding:12px 18px;background:#1f4e8c;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">Open my form</a></p>` +
    `<p>The link is yours; please do not share it. It works for ${DRIVER_CONSENT_LINK_DAYS} days.</p>`;
  return { subject: `${carrier}: how may we contact you?`, text, html };
}

