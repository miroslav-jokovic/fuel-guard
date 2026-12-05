import { z } from "zod";
import { defineAction, type ActionContract } from "./capabilities/action.js";
import { FOLLOW_UP_CATEGORIES, type FollowUpCategory } from "./followUpRules.js";
import { recordId } from "./recordId.js";

/**
 * How the orchestrator reaches a driver (OPERATIONS-ORCHESTRATOR-PLAN D-ORC18, amended by the owner's ruling
 * of 2026-12-02, orchestrator-log/2026-12-02-driver-channel-ruling.md; ORC-M2).
 *
 * ── The order, and why it is ours end to end ─────────────────────────────────────────────────────
 * 1. **Our driver app**: a message in the driver's own thread plus a push. It has our id from the moment it
 *    is written, our read marker (`thread_participants.last_read_at`), and the driver's reply arrives as the
 *    next row in the same thread, so the ledger needs no vendor reconciliation (D-ORC15).
 * 2. **SMS** on the driver-operations line (D-TR19): only to a number the office recorded as `agreed`, inside
 *    the carrier's 9 am–8 pm, and STOP is honoured. Used when the driver has no live app, or when the app
 *    message is still unread after the playbook's wait AND the playbook allows the fallback.
 * 3. **A call**: by a person from the desk's script, or (ORC-V1, D-ORC75) the automated `messaging.call_driver`
 *    (driverCallContract.ts) — consent that names calls, rung three only, one per problem; V1 rings only the office.
 * Nothing is sent through Samsara: it stays a data source (Q-ORC3 withdrawn).
 *
 * The CHOICE is `nextDriverChannel` below, one pure function, so the playbook runner and the desk cannot
 * order the channels differently. The SENDS are `messaging.message_driver` and `messaging.text_driver`;
 * their behaviour lives in `apps/api/src/modules/messaging/actions/` (lane M), never in a playbook.
 */

/**
 * A driver whose app has not checked in for this long has no live app. The app re-registers its push token
 * on every launch (`lastAppCheckIns`), so a week of silence means a phone that is off, replaced or signed
 * out — a message there would sit unread while the playbook waits for it.
 */
export const DRIVER_APP_LIVE_DAYS = 7;

/**
 * THE live-app rule (ORC-M4: "one rule, one home"). `lastSeenAt` is the newest check-in of any of the driver's
 * unrevoked devices (`lastAppCheckIns`); none, or one older than DRIVER_APP_LIVE_DAYS, is not live. The send
 * (`messaging.message_driver`) and the reader the playbooks ask (`driverAppLive`) both ask this one function, so
 * "has a live app" cannot mean two things in two places.
 */
export function isDriverAppLive(lastSeenAt: string | null | undefined, now: Date): boolean {
  if (!lastSeenAt) return false;
  const seen = Date.parse(lastSeenAt);
  return Number.isFinite(seen) && now.getTime() - seen <= DRIVER_APP_LIVE_DAYS * 86_400_000;
}

/** A send whose outcome is still unknown after this long is `unverified` and never re-sent (D-ORC15). */
export const DRIVER_SEND_UNVERIFIED_AFTER_MS = 10 * 60_000;

/** `messages_body_check` (0096): a thread message is at most 4,000 characters. */
export const DRIVER_APP_TEXT_MAX = 4000;
/** One SMS segment set we are willing to send a driver: ten segments' worth. */
export const DRIVER_SMS_TEXT_MAX = 1600;

const actionInput = (max: number) =>
  z.object({
    driverId: recordId(),
    text: z.string().trim().min(1).max(max),
    /**
     * The idempotency key, chosen BEFORE the call (D-ORC14): for the app it IS the `messages.id`, so a replay
     * collides with the posted row; for SMS it is the ledger's key, checked before Telnyx is called.
     */
    messageId: recordId(),
    caseId: recordId().nullable().default(null),
    runId: recordId().nullable().default(null),
    actionId: recordId().nullable().default(null),
    templateKey: z.string().trim().min(1).max(120).nullable().default(null),
  });

/**
 * Risk `reversible`, not `irreversible`: a message cannot be unsent, but the harm of a wrong one is bounded and
 * answered by a second message, which is how the office already corrects one. `irreversible` would cap every
 * driver message at `confirm` (D-ORC13), and the idling playbook (ORC-P2) exists to message a parked truck
 * without a person pressing Send. `user_confirm` is what `confirm` mode asks of a dispatcher.
 */
export const messageDriverAction = defineAction({
  key: "messaging.message_driver",
  module: "messaging",
  target: "messaging.driver",
  intent: "message",
  input: actionInput(DRIVER_APP_TEXT_MAX),
  risk: "reversible",
  approval: "user_confirm",
  idempotency: "required",
  timeoutMs: 15_000,
  auditAction: "messaging.driver_messaged",
  sectionRequired: "dispatch",
});

export const textDriverAction = defineAction({
  key: "messaging.text_driver",
  module: "messaging",
  target: "messaging.driver",
  intent: "message",
  input: actionInput(DRIVER_SMS_TEXT_MAX),
  risk: "reversible",
  approval: "user_confirm",
  idempotency: "required",
  timeoutMs: 30_000,
  auditAction: "messaging.driver_texted",
  sectionRequired: "dispatch",
});

/**
 * `messaging.notify_driver` (OPERATIONS-ORCHESTRATOR-PLAN D-ORC65, D-ORC55; ORC-CN0): the AI worker's one way to
 * reach a driver — ONE message id, sent to the driver's app thread AND by text on the driver line, together, with
 * an outcome per channel. Measured 2026-11-30: 1 of 195 drivers had signed in to our app, so the text is what
 * reaches drivers today; the app message goes too, so the thread is there the day they install it.
 *
 * Approval `none` (risk class `auto`, D-ORC65): a worker sends it without a person pressing Send. What bounds it is
 * not an approval but each channel's own door, unchanged — the app's live-login check and the driver's category
 * opt-out (`message_driver`), the number's recorded consent, its STOP, the opt-out and the quiet-hours rule
 * (`text_driver` → `driverLineTexter.send`). The two actions above stay `user_confirm`, for people.
 *
 * Length is the TEXT's cap: the same words go to both channels, so they must fit the smaller.
 */
/**
 * B5 (coordinator audit 2026-12-04): the worker's send must say what KIND of message it is. Its template key is
 * required and its namespace must be a case category (`idling.first`), because the driver's category opt-out
 * (D-ORC37) reads the category from that key — an uncategorised worker message would pass every category STOP.
 */
const notifyInput = actionInput(DRIVER_SMS_TEXT_MAX).extend({
  templateKey: z.string().trim().min(1).max(120).refine((k) => driverMessageCategory(k) !== null, {
    message: "templateKey must be <category>.<template>, with a case category (idling.first)",
  }),
});

export const notifyDriverAction = defineAction({
  key: "messaging.notify_driver",
  module: "messaging",
  target: "messaging.driver",
  intent: "message",
  input: notifyInput,
  risk: "reversible",
  approval: "none",
  idempotency: "required",
  timeoutMs: 45_000,
  auditAction: "messaging.driver_notified",
  sectionRequired: "dispatch",
});

/** What a caller passes (defaults unfilled); the action parses it. */
export type MessageDriverInput = z.input<typeof messageDriverAction.input>;
export type TextDriverInput = z.input<typeof textDriverAction.input>;
export type NotifyDriverInput = z.input<typeof notifyDriverAction.input>;

/** Lane M's actions, added to `ACTION_REGISTRY` with one line (plan §8.1). */
export function driverMessagingActions(): ActionContract[] {
  return [messageDriverAction, textDriverAction, notifyDriverAction];
}

/**
 * What one send came to. `uncertain` is never retried: after 10 minutes it is `unverified` (D-ORC15).
 *
 * `opted_out` (ORC-M4, D-ORC37) is its own outcome, not a `refused` reason: the driver asked us to stop this
 * category of message, so nothing went wrong and nothing should be retried or counted as a failed send. The
 * runner records it as a hold on the step (lane K's K6 maps it; the executor seam is lane P's). Its own kind,
 * so an executor written before it cannot fall through to "failed" without the compiler saying so.
 */
export type DriverSendOutcome =
  | { outcome: "sent"; communicationId: string | null }
  | { outcome: "replayed"; communicationId: string | null }
  | { outcome: "held"; reason: DriverHoldReason; communicationId: null }
  | { outcome: "opted_out"; category: DriverMessageCategory; communicationId: null }
  | { outcome: "refused"; reason: DriverSendRefusal; communicationId: string | null }
  | { outcome: "uncertain"; communicationId: string | null };

/**
 * One channel's part of a `notify_driver` (D-ORC65): `sent · held(reason) · refused(reason)`, plus `uncertain`.
 *   · `sent` — the channel took it; `replayed` says it had already gone under this message id, so nothing new went.
 *   · `held` — not now, try later: only the quiet-hours rule holds (D-ORC74). The runner's next wake re-sends.
 *   · `refused` — not on this channel, and retrying will not change that: no live app, no consent, STOP, the
 *     driver's opt-out of the category (`opted_out`, never counted as a failure).
 *   · `uncertain` — the provider did not answer, so it may have gone (D-ORC15). Not a fourth word the plan named,
 *     and kept anyway: folding it into `held` would re-send a text that may have arrived, and into `refused` would
 *     tell the worker nothing went when something may have. Never retried; the settle tier reports it.
 */
export type NotifyChannelOutcome =
  | { outcome: "sent"; replayed: boolean; communicationId: string | null }
  | { outcome: "held"; reason: DriverHoldReason; communicationId: null }
  | { outcome: "refused"; reason: DriverSendRefusal | "opted_out"; communicationId: string | null }
  | { outcome: "uncertain"; communicationId: string | null };

/** The whole `notify_driver`: each channel's outcome, and whether the problem counts as reached. */
export interface NotifyDriverOutcome {
  app: NotifyChannelOutcome;
  sms: NotifyChannelOutcome;
  /** D-ORC65: reached if EITHER channel sent (a replay of a sent message counts — it went). */
  reached: boolean;
}

/** One channel's send outcome, in `notify_driver`'s words. Pure. */
export function notifyChannelOutcome(o: DriverSendOutcome): NotifyChannelOutcome {
  switch (o.outcome) {
    case "sent":
      return { outcome: "sent", replayed: false, communicationId: o.communicationId };
    case "replayed":
      return { outcome: "sent", replayed: true, communicationId: o.communicationId };
    case "held":
      return { outcome: "held", reason: o.reason, communicationId: null };
    case "opted_out":
      return { outcome: "refused", reason: "opted_out", communicationId: null };
    case "refused":
      return { outcome: "refused", reason: o.reason, communicationId: o.communicationId };
    case "uncertain":
      return { outcome: "uncertain", communicationId: o.communicationId };
  }
}

/** Both channels' outcomes folded into one answer (D-ORC65). Pure. */
export function notifyDriverOutcome(app: DriverSendOutcome, sms: DriverSendOutcome): NotifyDriverOutcome {
  const a = notifyChannelOutcome(app);
  const t = notifyChannelOutcome(sms);
  return { app: a, sms: t, reached: a.outcome === "sent" || t.outcome === "sent" };
}

/**
 * Shadow's answer for a `notify_driver` (D-ORC110): what each channel's precheck said (null = it would go), folded
 * into the one reason the runner records as `wouldStop`, or null when the message would have reached the driver.
 * The same fold as a real send: an opt-out holds both channels (they read one category); out of hours holds the
 * text, and a held text is a deferral even when the app would post (D-ORC55, together); otherwise it reaches when
 * either channel would go; else the TEXT's refusal names why, because the text is what reaches drivers today. Pure.
 */
export function notifyWouldStop(app: DriverSendOutcome | null, sms: DriverSendOutcome | null): string | null {
  if (app?.outcome === "opted_out" || sms?.outcome === "opted_out") return "opted_out";
  if (sms?.outcome === "held") return sms.reason;
  if (app === null || sms === null) return null;
  return sms.outcome === "refused" ? sms.reason : app.outcome === "refused" ? app.reason : null;
}

export type DriverSendRefusal =
  | "unknown_driver"
  | "no_app_login"
  | "no_live_app"
  | "no_phone"
  | "not_agreed"
  | "stopped"
  | "texting_off"
  | "provider_refused"
  /** B6: no carrier name to put on the text — the carriers require the sender's name on every message. */
  | "no_carrier_name";

/**
 * Why a send is held — not now, try later. `quiet_hours` (D-ORC74); `error_before_send`: our own database failed
 * BEFORE the provider was called (audit SHOULD-FIX), so nothing went and the next wake may safely try again —
 * unlike `uncertain`, which is never retried.
 */
export type DriverHoldReason = "quiet_hours" | "error_before_send";

/**
 * B6 (coordinator audit 2026-12-04): every worker text names the carrier and says how to stop, in code — never
 * left to a prompt. The carrier's name leads (unless the text already starts with it) and "Reply STOP to end."
 * closes (unless the text already says "Reply STOP"). Pure; the result is what is sent and what the ledger keeps.
 */
export function frameDriverText(carrier: string, text: string): string {
  const name = carrier.trim();
  const body = text.trim();
  const named = body.toLowerCase().startsWith(name.toLowerCase()) ? body : `${name}: ${body}`;
  return /reply stop/i.test(named) ? named : `${named} Reply STOP to end.`;
}

/** The facts `nextDriverChannel` decides on; each one is read from our own tables. */
export interface DriverChannelFacts {
  /** A login whose app checked in within DRIVER_APP_LIVE_DAYS. */
  hasLiveApp: boolean;
  /** This attempt's app message, once sent: whether the driver has read it, and whether the wait is over. */
  appMessage: { read: boolean; waitOver: boolean } | null;
  /** The playbook's word: may an unread app message be followed by a text? */
  smsFallbackAllowed: boolean;
  /** `driver_text_numbers` standing of the driver's phone (D-TR19). */
  numberState: "agreed" | "stopped" | "none";
  /** Inside the carrier's 9 am–8 pm (`canSendSmsAt`). */
  inTextingHours: boolean;
}

export type DriverChannelStep =
  | { step: "driver_app" }
  | { step: "sms" }
  | { step: "wait" }
  | { step: "hold"; reason: "quiet_hours" }
  | { step: "call" }
  | { step: "done" };

/**
 * D-ORC18's order as one decision. The app first when it is live; SMS when there is no live app, or when the
 * app message is unread after the wait and the playbook allows it; a call when neither may be used. A read
 * app message is `done` — the playbook's recheck, not another message, decides what follows. A STOPPED or
 * never-agreed number is never texted, and out of hours a text is HELD, not sent and not skipped.
 */
export function nextDriverChannel(f: DriverChannelFacts): DriverChannelStep {
  if (f.hasLiveApp && !f.appMessage) return { step: "driver_app" };
  if (f.appMessage?.read) return { step: "done" };
  if (f.appMessage && !f.appMessage.waitOver) return { step: "wait" };
  const mayText = f.numberState === "agreed" && (!f.appMessage || f.smsFallbackAllowed);
  if (!mayText) return f.appMessage && !f.smsFallbackAllowed ? { step: "done" } : { step: "call" };
  return f.inTextingHours ? { step: "sms" } : { step: "hold", reason: "quiet_hours" };
}

// ─── Message categories and opt-outs (ORC-M4, D-ORC37) ─────────────────────────────────────────────

/**
 * A driver message's CATEGORY is the case category it is about (`FOLLOW_UP_CATEGORIES`, the desk's own list,
 * which D-ORC41 maps to a section). There is no second list of message categories: a STOP to an idle reminder
 * ends `idling` messages, and safety and dispatch (`route`) messages are other categories and continue. An
 * office member's own message, a training link or an applicant text has no category, so no category opt-out
 * touches it; the number's STOP still does (`driver_text_numbers`, D-TR19).
 *
 * `idling` joins `FOLLOW_UP_CATEGORIES` with lane C's ORC-C4 (D-ORC41). The table's CHECK (0702) is
 * `follow_ups`' own CHECK, `idling` included since 0684, so nothing here changes when it lands.
 */
export type DriverMessageCategory = FollowUpCategory;

/**
 * The category travels IN the template key, as its namespace: `<category>.<template>` (`idling.app.first`).
 * A message carries its template key on the action input and on its ledger row (`communications.template_key`),
 * so the send that checks an opt-out and the STOP that records one, hours later, read the category from the
 * same field by the same parse. No map from template keys to categories exists to fall out of date; a key
 * whose namespace is not a case category (`invite`, `follow_up_urgent`) is uncategorised.
 */
export function driverMessageCategory(templateKey: string | null | undefined): DriverMessageCategory | null {
  if (!templateKey) return null;
  const dot = templateKey.indexOf(".");
  if (dot <= 0) return null;
  const head = templateKey.slice(0, dot);
  return (FOLLOW_UP_CATEGORIES as readonly string[]).includes(head) ? (head as DriverMessageCategory) : null;
}

/** Builds a categorised template key, so a sender never spells the namespace by hand. */
export function driverMessageTemplateKey(category: DriverMessageCategory, template: string): string {
  const name = template.trim();
  if (!/^[a-z0-9][a-z0-9_.]{0,100}$/.test(name)) throw new Error(`template name "${template}" must be lower-case words`);
  return `${category}.${name}`;
}

/**
 * One opt-out fact (`driver_message_optouts`, append-only). `channel` is always `all` (D-ORC37: an opt-out is
 * honoured on SMS AND in the app). `state` lets a later fact lift an earlier one without editing it.
 *   · `sms_stop`: the driver replied STOP (the line's STOP family) to a categorised text → `opted_out`.
 *   · `sms_start`: the driver replied START → `resumed` for what the line's STOP recorded, as START lifts
 *     the number's own STOP ("only START undoes it", driverLine.ts).
 *   · `driver_app`: the app's own "stop these reminders" control (not built; the driver app's lane).
 */
export const DRIVER_MESSAGE_OPTOUT_STATES = ["opted_out", "resumed"] as const;
export type DriverMessageOptOutState = (typeof DRIVER_MESSAGE_OPTOUT_STATES)[number];
/**
 * `call` (the voice assistant's "stop calling" tool) and `reply` (opt-out intent the worker read in a reply) join
 * with 0713 (D-ORC73); both can only opt out. Nothing writes them before 0713 is on production.
 */
export const DRIVER_MESSAGE_OPTOUT_SOURCES = ["sms_stop", "sms_start", "driver_app", "call", "reply"] as const;
export type DriverMessageOptOutSource = (typeof DRIVER_MESSAGE_OPTOUT_SOURCES)[number];
/**
 * `all` = every channel (app, text, call). `calls` (0713, D-ORC73) = this category's CALLS only: FCC 26-67 lets a
 * revocation be limited to a channel, and "stop calling" means calls, not the texts the driver still wants.
 */
export const DRIVER_MESSAGE_OPTOUT_CHANNELS = ["all", "calls"] as const;
export type DriverMessageOptOutChannel = (typeof DRIVER_MESSAGE_OPTOUT_CHANNELS)[number];
/** What is being sent: a message (app or text) or a call. A `calls` opt-out holds only a call. */
export type DriverSendKind = "message" | "call";

export interface DriverMessageOptOutFact {
  category: DriverMessageCategory;
  /** Absent on a fact read before 0713 widened the column: every such fact is `all`. */
  channel?: DriverMessageOptOutChannel;
  state: DriverMessageOptOutState;
  source: DriverMessageOptOutSource;
  recordedAt: string;
}

const channelOf = (f: DriverMessageOptOutFact): DriverMessageOptOutChannel => f.channel ?? "all";

/** The newest fact per (category, channel): it alone decides (a later fact lifts an earlier one, never edits it). */
function newestPerCategory(facts: readonly DriverMessageOptOutFact[], channel: DriverMessageOptOutChannel = "all"): DriverMessageOptOutFact[] {
  const newest = new Map<DriverMessageCategory, DriverMessageOptOutFact>();
  for (const f of facts) {
    if (channelOf(f) !== channel) continue;
    const prev = newest.get(f.category);
    if (!prev || Date.parse(f.recordedAt) >= Date.parse(prev.recordedAt)) newest.set(f.category, f);
  }
  return [...newest.values()];
}

/**
 * The categories this driver may not be sent now. Pure. A message is held by the newest `all` fact; a call by
 * that OR the newest `calls` fact — a driver who said "stop calling" still gets the texts they agreed to, and a
 * driver who said STOP to everything is not called either.
 */
export function optedOutCategories(facts: readonly DriverMessageOptOutFact[], kind: DriverSendKind = "message"): Set<DriverMessageCategory> {
  const out = (channel: DriverMessageOptOutChannel) => newestPerCategory(facts, channel).filter((f) => f.state === "opted_out").map((f) => f.category);
  return new Set(kind === "call" ? [...out("all"), ...out("calls")] : out("all"));
}

/**
 * What a START lifts: the categories whose newest `all` fact is a line STOP. An opt-out from the app's own control
 * is the app's to lift; a START by text answers the STOP by text, and never a "stop calling".
 */
export function categoriesStartLifts(facts: readonly DriverMessageOptOutFact[]): DriverMessageCategory[] {
  return newestPerCategory(facts).filter((f) => f.state === "opted_out" && f.source === "sms_stop").map((f) => f.category);
}

/** A driver-app message's read state, from the driver's read marker (`messageReadState`, ORC-M4). */
export interface DriverMessageReadState {
  /** When the message was posted in the thread. */
  postedAt: string;
  /** The driver's read marker has passed the message. */
  read: boolean;
  /** The marker's time, once read: the driver read it by then at the latest. */
  readAt: string | null;
}
