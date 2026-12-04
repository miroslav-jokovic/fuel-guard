import { z } from "zod";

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
