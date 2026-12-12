import type { Env } from "../env.js";
import { outboundAllowed, WITHHELD_DETAIL } from "./outboundAllowlist.js";

/**
 * Provider-agnostic SMS sender (A11b) — `mailer.ts`'s shape, deliberately.
 *
 * Plain fetch, no SDK; `none` is a no-op so the app runs unchanged with nothing configured, which is
 * how it ships. The one structural difference from the mailer is that this refuses to send at all
 * unless a caller has already proved consent and a civil hour: `sendSms` takes bytes to a number, and
 * every decision about WHETHER lives in `applicationSms.ts` where it can be tested without a provider.
 *
 * ── THE PROVIDER IS TELNYX (2026-09-06) ───────────────────────────────────────────────────────
 * Twilio was the placeholder this file was written against and was never configured — no account,
 * no number, `TWILIO_AUTH_TOKEN` unset in production, so inbound SMS was dormant rather than broken.
 * Its branch was REMOVED rather than kept beside the new one: two transports where one is used is a
 * second way to do this that nobody exercises, and the first thing to rot.
 *
 * ── ⚠ NOTHING HERE HAS EVER TALKED TO A REAL CARRIER ──────────────────────────────────────────
 * Measured 2026-09-06 against the live Telnyx account: the API key authenticates and the balance is
 * real, but the account holds **0 phone numbers and 0 messaging profiles**, so there is nothing to
 * send FROM. That plus 10DLC brand/campaign registration — an owner act with a multi-week lead time
 * (§6), started at A1 and not complete — is why `SMS_PROVIDER` stays `none`. Until then every send is
 * a no-op returning `ok: false`, and the request shape below is written from Telnyx's published v2
 * API rather than from a response anybody has seen. Wired, tested against a stub, unproven against
 * the wire — stated here rather than discovered by whoever turns it on.
 */

/**
 * Which programme a text belongs to, and therefore which number it leaves from.
 *
 * ── TWO LINES BECAUSE A NUMBER IS VERIFIED FOR ONE USE (2026-11-13) ───────────────────────────
 * The toll-free number behind `TELNYX_FROM` is verified with the mobile carriers as "HR / Staffing",
 * and its filing describes applicant texts only. Telnyx allows one use case per number, and filing a
 * new one un-verifies the number until it is approved — about a week in which no applicant could be
 * texted. So office alert texts (HOME-TIME-PLAN HT6) leave from a number of their own, verified for
 * what they are, and never from the recruiting one: a text outside a number's filed use is what gets
 * the number blocked for everybody on it.
 *
 * There is NO fallback from `staff_alerts` to the applicant sender, on purpose. Unset means alert
 * texts are not offered at all (`smsConfigured(env, "staff_alerts")` is what the pages ask).
 *
 * ── A THIRD: DRIVER OPERATIONS (2026-11-28, D-TR19) ──────────────────────────────────────────
 * Safety-training links to hired drivers and to people the office names by phone number (Q-TR9 (a)).
 * Same rule, same reason: its own number on its own messaging profile, filed for what it carries,
 * no fallback to either other line (`TELNYX_DRIVERS_*`).
 */
export const SMS_LINES = ["applicants", "staff_alerts", "drivers"] as const;
export type SmsLine = (typeof SMS_LINES)[number];

export interface OutgoingSms {
  to: string;
  /** The whole message, INCLUDING the sender identification carriers require. */
  body: string;
  /** The line it leaves on. Absent means `applicants` — every caller that predates the second line. */
  line?: SmsLine;
}

export interface SmsResult {
  ok: boolean;
  provider: "telnyx" | "none";
  status?: number;
  detail?: string;
  /** The provider's id for the message, for matching a delivery receipt later. */
  messageId?: string;
}

// A sender is a number OR a messaging profile — Telnyx accepts either, and a profile picks a number
// from its pool. Requiring one of the two rather than the number specifically is what lets the account
// move to a pool later without this file changing.
type Sender = { from: string } | { messaging_profile_id: string };
const lineSenderVars = (env: Env, line: SmsLine): [string | undefined, string | undefined] =>
  line === "staff_alerts"
    ? [env.TELNYX_ALERTS_FROM, env.TELNYX_ALERTS_MESSAGING_PROFILE_ID]
    : line === "drivers"
      ? [env.TELNYX_DRIVERS_FROM, env.TELNYX_DRIVERS_MESSAGING_PROFILE_ID]
      : [env.TELNYX_FROM, env.TELNYX_MESSAGING_PROFILE_ID];
const senderOf = (env: Env, line: SmsLine): Sender | null => {
  const [from, profile] = lineSenderVars(env, line);
  return from ? { from } : profile ? { messaging_profile_id: profile } : null;
};

/**
 * Whether a message COULD leave at all — a provider, its key, and something to send from. The one
 * definition `sendSms` itself sends on, exported so a caller that must record "not configured" before
 * asking anything else (a load dispatch, LR-D2) reads the same answer rather than restating it. Asked
 * per line: the applicant number being set says nothing about whether an office alert can be texted.
 */
export const smsConfigured = (env: Env, line: SmsLine = "applicants"): boolean =>
  env.SMS_PROVIDER === "telnyx" && Boolean(env.TELNYX_API_KEY) && senderOf(env, line) !== null;

/**
 * The driver line's one number, for a driver to text (D-RW83: `BREAKDOWN`) — the number the line SENDS from, so it is
 * the number the driver already sees our texts come from. Null when the line cannot send, or sends only through a
 * messaging profile (a pool has no one number to show): the app then shows no texting line rather than a guess.
 */
export function driverTextLineNumber(env: Env): string | null {
  if (!smsConfigured(env, "drivers")) return null;
  const digits = (env.TELNYX_DRIVERS_FROM ?? "").replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

/**
 * Send one message.
 *
 * ⚠ It does NOT check consent, quiet hours or opt-out state. That is not an omission: those checks
 * need the database and the clock, they are the entire risk surface, and burying them behind a
 * transport function would make them untestable without a provider. Each caller owns them for its own
 * kind of text: `applicationSms.ts` for applicants (consent, suppression, the applicant's civil hour),
 * `messaging/alertContacts.ts` and `messaging/alertTexts.ts` for office alert texts (a number the person
 * confirmed by code and has not stopped, the carrier's quiet window).
 */
export async function sendSms(env: Env, message: OutgoingSms): Promise<SmsResult> {
  // Staging guard (outboundAllowlist.ts): a no-op in production, where the variable is unset.
  if (!outboundAllowed(env, message.to)) {
    console.warn(`[sms] to=${redactNumber(message.to)} withheld by OUTBOUND_ALLOWLIST`);
    return { ok: false, provider: "none", detail: WITHHELD_DETAIL };
  }
  try {
    const line = message.line ?? "applicants";
    const sender = senderOf(env, line);
    if (smsConfigured(env, line) && sender) {
      const r = await fetch("https://api.telnyx.com/v2/messages", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.TELNYX_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...sender, to: message.to, text: message.body }),
        signal: AbortSignal.timeout(10_000),
      });
      const body = (await r.json().catch(() => null)) as {
        data?: { id?: string };
        errors?: Array<{ detail?: string; title?: string }>;
      } | null;
      // Telnyx reports failures as an `errors` array; take the first, title included, because
      // "Invalid phone number" and "Insufficient balance" arrive under the same status.
      const err = body?.errors?.[0];
      const detail = err ? [err.title, err.detail].filter(Boolean).join(": ") : undefined;
      if (!r.ok) {
        // Never the message body: it names a driver and carries their link.
        console.error(`[sms] telnyx ${r.status} ${detail ?? ""} | to=${redactNumber(message.to)}`);
      }
      return { ok: r.ok, provider: "telnyx", status: r.status, detail, messageId: body?.data?.id };
    }
    return { ok: false, provider: "none", detail: "No SMS provider configured" };
  } catch (e) {
    return { ok: false, provider: env.SMS_PROVIDER, detail: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * A number, in a log.
 *
 * The root CLAUDE.md's rule — never log PII — with a phone number treated as PII, because in this
 * product it is the one identifier that reaches a person directly. The last four are enough to match
 * a complaint to a send and useless to anyone reading a log dump.
 */
export const redactNumber = (phone: string): string =>
  phone.length <= 4 ? "****" : `${"*".repeat(phone.length - 4)}${phone.slice(-4)}`;

/**
 * The one inbound shape this product cares about, pulled out of a Telnyx webhook.
 *
 * Defensive on purpose, the way `parseSamsaraFuelEvent` is: a messaging profile emits several event
 * types down the same webhook — `message.sent`, `message.finalized`, delivery receipts — and only
 * `message.received` is a person texting us. Everything else must be recognised as *not a message*
 * rather than parsed into an empty one, because an empty `from` reaching `handleInboundSms` would be
 * a silent no-op that looks identical to an opt-out we failed to honour.
 *
 * ⚠ `to` is an ARRAY in Telnyx's payload and `from` is an object; neither is the flat string Twilio
 * sent. That difference is the whole reason this function exists rather than the route reading two
 * fields inline.
 */
export interface ParsedInboundSms {
  /** True only for a real inbound message — a receipt or profile event is not one. */
  isInbound: boolean;
  /** E.164 as the carrier gave it; `normalisePhone` in `applicationSms.ts` owns the canonical form. */
  from: string;
  text: string;
  /** OUR number the person texted, and the messaging profile it sits on: which line the reply is about. */
  to: string;
  messagingProfileId: string;
  /** Telnyx's id for the inbound message — what keeps a retried webhook from recording a reply twice (ORC-M2). */
  id: string;
}

export function parseTelnyxInboundSms(body: unknown): ParsedInboundSms {
  const data = (body as { data?: Record<string, unknown> } | null)?.data;
  const payload = data?.payload as
    | { id?: unknown; from?: { phone_number?: unknown }; to?: Array<{ phone_number?: unknown }>; messaging_profile_id?: unknown; text?: unknown }
    | undefined;
  const from = typeof payload?.from?.phone_number === "string" ? payload.from.phone_number : "";
  const text = typeof payload?.text === "string" ? payload.text : "";
  const firstTo = Array.isArray(payload?.to) ? payload.to[0]?.phone_number : undefined;
  const to = typeof firstTo === "string" ? firstTo : "";
  const messagingProfileId = typeof payload?.messaging_profile_id === "string" ? payload.messaging_profile_id : "";
  // The event type is the gate, not the presence of a `from`: `message.sent` carries one too, and
  // treating our OWN outbound message as an inbound STOP would revoke the consent we just used.
  const id = typeof payload?.id === "string" ? payload.id : "";
  return { isInbound: data?.event_type === "message.received" && from !== "", from, text, to, messagingProfileId, id };
}

const digitsOf = (phone: string): string => phone.replace(/\D/g, "");

/**
 * Which line an inbound text is a reply on: the staff-alert or driver-operations line when it was sent
 * to that line's number (or arrived on that line's own messaging profile), the applicant line otherwise.
 *
 * A reply belongs to the number it was sent to. STOP to the alert number stops alert texts and leaves
 * an applicant's consent alone, and the reverse — the mobile carriers block per number too, so a START
 * honoured across lines would switch on texts the carrier is still refusing. Anything unrecognised is
 * the applicant line: it was the only line for the first two months, and its handler is the one that
 * must never miss a STOP.
 */
export function inboundSmsLine(env: Env, inbound: Pick<ParsedInboundSms, "to" | "messagingProfileId">): SmsLine {
  for (const line of ["staff_alerts", "drivers"] as const) {
    const [from, profile] = lineSenderVars(env, line);
    if (from && digitsOf(inbound.to) === digitsOf(from)) return line;
    // The profile decides only when it is the line's OWN: two numbers on one shared profile are told apart by number.
    if (profile && profile !== env.TELNYX_MESSAGING_PROFILE_ID && inbound.messagingProfileId === profile) return line;
  }
  return "applicants";
}

/**
 * A delivery receipt (A-11, C2d): Telnyx's `message.finalized`, the one event that says what became of
 * a message after the API accepted it. Before this the webhook answered every non-inbound event with
 * "ignored", so a text a carrier refused read as sent for ever.
 *
 * ⚠ The shape is Telnyx's published v2 webhook (`data.payload.id`, and a status PER recipient in
 * `data.payload.to[]`), pinned by a fixture, not yet seen from the live account. We send to one
 * recipient, so the first status is the message's. Anything else — `message.sent`, an inbound
 * message, a malformed body — is not a receipt and returns null.
 */
export function parseTelnyxDeliveryReceipt(body: unknown): { messageId: string; status: string; to: string } | null {
  const data = (body as { data?: Record<string, unknown> } | null)?.data;
  if (data?.event_type !== "message.finalized") return null;
  const payload = data.payload as { id?: unknown; to?: Array<{ status?: unknown; phone_number?: unknown }> } | undefined;
  const messageId = typeof payload?.id === "string" ? payload.id : "";
  const status = typeof payload?.to?.[0]?.status === "string" ? payload.to[0].status : "";
  // The number it went to (ORC-M2): the ledger's index is per org, and the driver line finds the org by number.
  const to = typeof payload?.to?.[0]?.phone_number === "string" ? payload.to[0].phone_number : "";
  return messageId && status ? { messageId, status, to } : null;
}
