/**
 * A driver's consent to be texted and to be called by an automated assistant (OPERATIONS-ORCHESTRATOR-PLAN
 * D-ORC72, D-ORC80/81; table `driver_contact_consents`, 0713).
 *
 * ── ONE FACT PER ROW, THE NEWEST DECIDES ────────────────────────────────────────────────────────────
 * Every grant and every revocation is its own append-only row, per channel. What a driver has agreed to NOW is
 * the newest row per channel, folded here (`contactConsentNow`), so the reader the senders ask and a test that
 * replays a history cannot fold it two ways. A channel with no row is `none`, and `none` sends nothing.
 *
 * ── TEXTS AND CALLS ARE TWO GRANTS ──────────────────────────────────────────────────────────────────
 * D-ORC72e / D-ORC81: a consent recorded for texts never covers a call. The form (CN1) and, if Q-ORC45 keeps it,
 * the verbal script ask both, and each answer is its own row, so a driver can say yes to one and no to the other.
 *
 * ── WHAT THIS IS NOT, YET ───────────────────────────────────────────────────────────────────────────
 * `driver_text_numbers` (0666) is still what the driver line's send reads (D-ORC72c). Its reader moves here in
 * a second step, once the portal (CN1) writes grants here and the line's own agreement writes here too; until
 * then a STOP and a START write BOTH (`driverLine.ts`), so neither record falls behind the other.
 */

export const CONTACT_CHANNELS = ["texts", "calls"] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number];

export const CONTACT_CONSENT_STATES = ["granted", "revoked"] as const;
export type ContactConsentState = (typeof CONTACT_CONSENT_STATES)[number];

/** How a grant was given — the 0713 CHECK's `granted` half. `web_form` counts for texts only once CN2 is verified. */
export const CONTACT_GRANT_METHODS = ["verbal", "web_form", "sms_start"] as const;
/** How a revocation was said — every reasonable means (D-ORC73, FCC 26-67). */
export const CONTACT_REVOKE_METHODS = ["sms_stop", "call", "driver_app", "reply", "office"] as const;
export type ContactConsentMethod = (typeof CONTACT_GRANT_METHODS)[number] | (typeof CONTACT_REVOKE_METHODS)[number];

/** The words version a driver's own START is recorded under: they restored what their STOP took, nothing more. */
export const SMS_START_WORDS_VERSION = "sms_start";

export interface ContactConsentFact {
  channel: ContactChannel;
  state: ContactConsentState;
  method: ContactConsentMethod;
  phone: string;
  recordedAt: string;
}

export interface ContactConsentNow {
  /** The newest fact's state per channel; `none` when the channel has never been asked. */
  texts: ContactConsentState | "none";
  calls: ContactConsentState | "none";
  /** The number the newest GRANT names, per channel — consent is to be reached at a number (0713). */
  textsPhone: string | null;
  callsPhone: string | null;
}

/** The newest fact per channel decides. Ties on the instant go to the revocation: unclear is "no" (D-ORC73). */
export function contactConsentNow(facts: readonly ContactConsentFact[]): ContactConsentNow {
  const newest = new Map<ContactChannel, ContactConsentFact>();
  for (const f of facts) {
    const prev = newest.get(f.channel);
    const at = Date.parse(f.recordedAt);
    const prevAt = prev ? Date.parse(prev.recordedAt) : -Infinity;
    if (!prev || at > prevAt || (at === prevAt && f.state === "revoked")) newest.set(f.channel, f);
  }
  const of = (c: ContactChannel) => newest.get(c);
  const phoneOf = (c: ContactChannel) => (of(c)?.state === "granted" ? of(c)!.phone : null);
  return { texts: of("texts")?.state ?? "none", calls: of("calls")?.state ?? "none", textsPhone: phoneOf("texts"), callsPhone: phoneOf("calls") };
}

/**
 * May this driver be reached on `channel` at `phone` now? Only a standing grant FOR THAT NUMBER says yes: a
 * driver who changed phones has not agreed for the new one, and a texts grant never answers for calls.
 */
export function contactAllowed(now: ContactConsentNow, channel: ContactChannel, phone: string): boolean {
  return channel === "texts" ? now.texts === "granted" && now.textsPhone === phone : now.calls === "granted" && now.callsPhone === phone;
}
