import { z } from "zod";

/**
 * What the AI reads out of a broker's email about one of our loads (BROKER-MAIL-WORKER-PLAN BMW-4, D-BMW5,
 * D-BMW11). The `broker_mail` worker's first stage. The AI names three things:
 * - what the broker asks for;
 * - how urgent it is;
 * - any load references it can see.
 *
 * Code then checks those references against our own loads, so the AI proposes a number and never a load
 * (D-BMW2). One read per message, stored in `broker_mail_reads` (0756) with what it cost.
 *
 * ── WHY ITS OWN LIST OF ASKS ─────────────────────────────────────────────────────────────────────────────
 * `BROKER_MAIL_ASK_KINDS` is what the gateway's word rules can find in a subject (0656's CHECK on
 * `broker_mail_messages.ask_kinds`). The read adds the two asks D-BMW5 names that no subject rule finds:
 * - `rate_confirmation`: a rate or a revised RC. BMW-6 files these on the lumper case.
 * - `detention`: detention or layover pay.
 * The gateway's list is not widened: its CHECK would need a migration, and the gateway does not need the
 * two words.
 */
export const BROKER_MAIL_READ_ASKS = [
  "eta",
  "location",
  "tracking_link",
  "appointment",
  "pod",
  "delay_reason",
  "rate_confirmation",
  "detention",
  "other",
] as const;
export type BrokerMailReadAsk = (typeof BROKER_MAIL_READ_ASKS)[number];

/**
 * How soon the broker needs an answer.
 * - `high`: the broker says it is urgent, escalates, threatens the load or a fine, or asks again after no answer.
 * - `normal`: a question that wants an answer today.
 * - `low`: nothing is asked (a confirmation, a thank-you, a notice).
 */
export const BROKER_MAIL_URGENCIES = ["high", "normal", "low"] as const;
export type BrokerMailUrgency = (typeof BROKER_MAIL_URGENCIES)[number];

/**
 * The AI's view of the kind, beside code's (0750 `broker_mail_kind`). Only `load` messages are read, because only
 * their text is stored (D-BMW4). So this counts how often code's `load` is wrong. It never changes the stored kind
 * while the worker is in Shadow.
 */
export const BROKER_MAIL_READ_KINDS = ["load", "offer", "system", "auto_reply", "other"] as const;
export type BrokerMailReadKind = (typeof BROKER_MAIL_READ_KINDS)[number];

/**
 * How a read that reached the model ended. Only `read` carries asks. The others are recorded so their cost is counted,
 * and they are never asked again; the message keeps its word-rule asks. A call that never reached the model (a network
 * error, a 5xx after the SDK's retries) records nothing and is tried again on the next tick.
 */
export const BROKER_MAIL_READ_OUTCOMES = ["read", "off_schema", "no_tool_use", "refused"] as const;
export type BrokerMailReadOutcome = (typeof BROKER_MAIL_READ_OUTCOMES)[number];

/** At most this many references per read. A broker's email names its load once or twice, not ten times. */
export const BROKER_MAIL_READ_REFERENCES_MAX = 5;
/** Our loads' references are 6–12 characters (McLeod orders, broker numbers, POs). 4–25 leaves room on both sides. */
const REF_MIN = 4;
const REF_MAX = 25;
/** A label in front of a number: "Load#", "Order No.", "PO:", "Pro #", "Conf". Only with a separator or a space after it. */
const REF_LABEL = /^(load|order|po|pro|ref|reference|bol|pu|pickup|conf|confirmation|shipment)\s*(#|no\.?|number|id|:)?[\s#:.-]+/i;

/**
 * The tool the model fills in. Its JSON schema is derived from this (`callForcedTool`), and the answer is parsed with
 * it before anyone sees it.
 */
export const brokerMailReadSchema = z
  .object({
    kind: z.enum(BROKER_MAIL_READ_KINDS),
    asks: z.array(z.enum(BROKER_MAIL_READ_ASKS)).max(BROKER_MAIL_READ_ASKS.length),
    urgency: z.enum(BROKER_MAIL_URGENCIES),
    references: z.array(z.string().max(60)).max(BROKER_MAIL_READ_REFERENCES_MAX),
  })
  .strict();
export type BrokerMailRead = z.infer<typeof brokerMailReadSchema>;

/**
 * A reference as the match function compares it (0750 `mailgw_match_loads`): letters and digits only, upper case,
 * with a leading label such as "Load#" removed. Anything shorter than 4 or longer than 25 is dropped, so a stray "PO"
 * or a pasted tracking URL is not a lookup.
 */
export function normaliseReadReference(raw: string): string | null {
  // A label the model copied with the number ("Load# 576832035", "PO: 4471") would make a token no load carries.
  const t = raw.trim().replace(REF_LABEL, "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return t.length >= REF_MIN && t.length <= REF_MAX ? t : null;
}

/** The read's references, normalised and de-duplicated, in the model's order. */
export function readReferenceTokens(refs: readonly string[]): string[] {
  const out: string[] = [];
  for (const r of refs) {
    const t = normaliseReadReference(r);
    if (t && !out.includes(t)) out.push(t);
  }
  return out.slice(0, BROKER_MAIL_READ_REFERENCES_MAX);
}

/** Asks de-duplicated, `other` only when nothing more specific was named. */
export function readAsks(asks: readonly BrokerMailReadAsk[]): BrokerMailReadAsk[] {
  const set = [...new Set(asks)];
  return set.length > 1 ? set.filter((a) => a !== "other") : set;
}

/**
 * The read's daily ceiling per carrier, in micro-USD: $2. D-BMW5 measured about 700 external, non-noise messages a
 * day. About a quarter are about a load, so about 200 reads. At about 2,000 tokens each on Haiku 5.5 ($0.10 / $0.50
 * per MTok), that is under $0.10 a day. $2 is twenty times that, so only a loop or a mail storm reaches it. D-BMW5
 * resets it to 3× the Shadow week's measured cost.
 */
export const BROKER_MAIL_READ_DAILY_BUDGET_MICRO_USD = 2_000_000;

/** Most reads one tick makes per carrier: a minute's tick at 20 covers a burst of 1,200 an hour. */
export const BROKER_MAIL_READ_BATCH = 20;

/**
 * Only messages received in the last day are read. An older message is past its answer (owner R1: loads last 1–7
 * days, and a broker's question is hours, not days). This also stops the first switch-on from reading the whole
 * stored week in one go.
 */
export const BROKER_MAIL_READ_WINDOW_HOURS = 24;
