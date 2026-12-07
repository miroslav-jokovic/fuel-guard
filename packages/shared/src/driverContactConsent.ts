import type { DriverConsentFormState } from "./driverConsentForm.js";
import { z } from "zod";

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
 * D-ORC72e / D-ORC81: a consent recorded for texts never covers a call. The form (CN1) and the verbal script ask
 * both, and each answer is its own row, so a driver can say yes to one and no to the other. The owner's attestation
 * for company drivers (D-ORC121, `driverConsentAttestation.ts`) also writes one row per channel — the consent it
 * records covers both, but a driver's own "no" to one channel still stands on that channel alone.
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

/**
 * How a grant was given — the 0713 CHECK's `granted` half, widened by 0720. `web_form` counts for texts only once CN2
 * is verified. `attested`: the owner recorded the consent a company driver (W-2) already gave by giving their number
 * for work (D-ORC121) — the owner is `recorded_by`, the owner's confirmed words are `words`.
 */
export const CONTACT_GRANT_METHODS = ["verbal", "web_form", "sms_start", "attested"] as const;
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
  /** How the newest fact per channel was given or taken (`verbal`, `attested`, `sms_stop` …); null when never asked. */
  textsMethod: ContactConsentMethod | null;
  callsMethod: ContactConsentMethod | null;
}

/** The newest fact per channel, the one that decides. Ties on the instant go to the revocation: unclear is "no" (D-ORC73). */
export function newestContactFacts(facts: readonly ContactConsentFact[]): Map<ContactChannel, ContactConsentFact> {
  const newest = new Map<ContactChannel, ContactConsentFact>();
  for (const f of facts) {
    const prev = newest.get(f.channel);
    const at = Date.parse(f.recordedAt);
    const prevAt = prev ? Date.parse(prev.recordedAt) : -Infinity;
    if (!prev || at > prevAt || (at === prevAt && f.state === "revoked")) newest.set(f.channel, f);
  }
  return newest;
}

/** What a driver has agreed to now, folded from `newestContactFacts`. */
export function contactConsentNow(facts: readonly ContactConsentFact[]): ContactConsentNow {
  const newest = newestContactFacts(facts);
  const of = (c: ContactChannel) => newest.get(c);
  const phoneOf = (c: ContactChannel) => (of(c)?.state === "granted" ? of(c)!.phone : null);
  return {
    texts: of("texts")?.state ?? "none", calls: of("calls")?.state ?? "none", textsPhone: phoneOf("texts"), callsPhone: phoneOf("calls"),
    textsMethod: of("texts")?.method ?? null, callsMethod: of("calls")?.method ?? null,
  };
}

/**
 * May this driver be reached on `channel` at `phone` now? Only a standing grant FOR THAT NUMBER says yes: a
 * driver who changed phones has not agreed for the new one, and a texts grant never answers for calls.
 */
export function contactAllowed(now: ContactConsentNow, channel: ContactChannel, phone: string): boolean {
  return channel === "texts" ? now.texts === "granted" && now.textsPhone === phone : now.calls === "granted" && now.callsPhone === phone;
}

// ─── Recording a driver's spoken yes (Q-ORC45 (a), owner 2026-12-04; ORC-CN0) ─────────────────────────────────

/**
 * The calls question (D-ORC81, Q-ORC34 (a)), asked right after the filed texts script and answered on its own. Voice
 * calls are not part of the carrier's TEXT filing, so this sentence is a consent wording change, not a filing change.
 */
export const DRIVER_CALLS_QUESTION =
  '"And may we also call you at this number with an automated assistant about the same notices? Saying no changes nothing, and you can tell it to stop calling at any time."';

/**
 * The words a verbal grant stores (`driver_contact_consents.words`), per channel, and their version. The texts words
 * are the filed script's confirmation unchanged (`DRIVER_TEXT_CONSENT`, D-TR19 — the filing describes exactly that
 * opt-in, Q-ORC45's reason to keep it); the calls words are the question above. Changing a word is a new version.
 */
export const DRIVER_VERBAL_CALLS_CONSENT = {
  version: "driver-calls-verbal-2026-12-04",
  text: "I asked them the calls question above and they said yes: they agreed to be called at this number by an automated assistant about their safety training and driving work. They can say \"stop calling\" on any call.",
} as const;

/**
 * One step of the verbal script as the API built it for this carrier (audit 2026-12-04 SHOULD-FIX): what the office
 * reads aloud, what it confirms by recording, and the version of those words. The page shows exactly these, so the
 * words a grant stores are the words that were on the office's screen — never a copy the page assembled itself.
 */
export interface VerbalScriptStep {
  read: string;
  confirm: string;
  version: string;
}
export interface DriverVerbalScript {
  texts: VerbalScriptStep;
  calls: VerbalScriptStep;
}

/**
 * What the office sends when it records a spoken yes. Two answers, never one: a driver may say yes to texts and no
 * to calls (D-ORC72e). At least one must be yes — a "no" to both is recorded by not pressing the button.
 * `versions` echoes the version of each step the office read, from the GET; a ticked channel without one is refused
 * here, and one that is not the version the API would store now is refused there (`script_changed`) — the words
 * changed while the panel was open, so what was read is not what would be recorded.
 */
const scriptVersion = z.string().trim().min(1).max(100).optional();
export const recordVerbalConsentSchema = z
  .object({ texts: z.boolean(), calls: z.boolean(), versions: z.object({ texts: scriptVersion, calls: scriptVersion }) })
  .refine((b) => b.texts || b.calls, { message: "Tick what they said yes to" })
  .refine((b) => (!b.texts || !!b.versions.texts) && (!b.calls || !!b.versions.calls), {
    message: "Reload the page: the script you read did not say which version it was",
  });
export type RecordVerbalConsentRequest = z.infer<typeof recordVerbalConsentSchema>;

/**
 * "They asked us to stop" (coordinator audit 2026-12-04, B4; D-ORC73): the driver told a person — by phone, in the
 * yard — to stop texts, calls or both. Each is its own `office` revocation naming who heard it; a texts stop also
 * stops the number on the driver line, so only the driver's own START lifts it. `said` is what they said, kept as
 * the revocation's words.
 */
export const recordOfficeStopSchema = z
  .object({ texts: z.boolean(), calls: z.boolean(), said: z.string().trim().max(500).default("") })
  .refine((b) => b.texts || b.calls, { message: "Tick what they asked us to stop" });
export type RecordOfficeStopRequest = z.input<typeof recordOfficeStopSchema>;

/** One channel's standing on the driver page. */
export interface ContactChannelView {
  state: ContactConsentState | "none";
  /** When the newest fact was recorded, and how (`verbal`, `web_form`, `sms_stop` …). */
  at: string | null;
  method: ContactConsentMethod | null;
}

/** `GET /api/drivers/:id/contact-consent`. `phone` is the driver's number as it would be texted, or null. */
export interface DriverContactConsentView {
  phone: string | null;
  texts: ContactChannelView;
  calls: ContactChannelView;
  /** The number replied STOP on the driver line: only their START lifts it, never the office (0666). */
  lineStopped: boolean;
  /** The script to read for this carrier, word for word, with each step's version (echoed back on record). */
  script: DriverVerbalScript;
  /** ORC-CN1b: where the signed form stands — sent, opened, signed, expired (`driverConsentFormStatus`). */
  form?: DriverConsentFormState;
}
