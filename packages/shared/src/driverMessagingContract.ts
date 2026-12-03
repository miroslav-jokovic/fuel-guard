import { z } from "zod";
import { defineAction, type ActionContract } from "./capabilities/action.js";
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
 * 3. **A call** by a person, from the desk's script — never automated.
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

/** What a caller passes (defaults unfilled); the action parses it. */
export type MessageDriverInput = z.input<typeof messageDriverAction.input>;
export type TextDriverInput = z.input<typeof textDriverAction.input>;

/** Lane M's actions, added to `ACTION_REGISTRY` with one line (plan §8.1). */
export function driverMessagingActions(): ActionContract[] {
  return [messageDriverAction, textDriverAction];
}

/** What one send came to. `uncertain` is never retried: after 10 minutes it is `unverified` (D-ORC15). */
export type DriverSendOutcome =
  | { outcome: "sent"; communicationId: string | null }
  | { outcome: "replayed"; communicationId: string | null }
  | { outcome: "held"; reason: "quiet_hours"; communicationId: null }
  | { outcome: "refused"; reason: DriverSendRefusal; communicationId: string | null }
  | { outcome: "uncertain"; communicationId: string | null };

export type DriverSendRefusal =
  | "unknown_driver"
  | "no_app_login"
  | "no_live_app"
  | "no_phone"
  | "not_agreed"
  | "stopped"
  | "texting_off"
  | "provider_refused";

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
