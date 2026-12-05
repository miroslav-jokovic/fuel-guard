import type { SupabaseClient } from "@supabase/supabase-js";
import { notifyDriverAction, notifyDriverOutcome, notifyWouldStop, type DriverSendOutcome, type NotifyDriverInput, type NotifyDriverOutcome } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import type { DriverLineTexter } from "../driverLine.js";
import { messageDriver, messageDriverPrecheck } from "./messageDriver.js";
import { textDriver, textDriverShadow, type TextShadowTarget } from "./textDriver.js";

/**
 * `messaging.notify_driver` (OPERATIONS-ORCHESTRATOR-PLAN D-ORC65, D-ORC55; ORC-CN0): one message id, sent to the
 * driver's app thread AND by text on the driver line, together. The worker's only way to reach a driver; approval
 * `none`, so nothing here may be looser than what a person's Send passes.
 *
 * ── TWO DOORS, NOT A THIRD ──────────────────────────────────────────────────────────────────────────
 * Each channel goes through its own action, unchanged: `messageDriver` (opt-out, live app, ledger-first) and
 * `textDriver` (opt-out, the number's consent and STOP, quiet hours at the truck's location — `driverLineTexter`).
 * So every rule a channel has is the rule it already had, and a third copy of them cannot drift. The two share
 * the message id, and each already keys its own replay on it (`driver_app:<id>`, `driver_sms:<id>`), so a
 * runner that replays a `notify_driver` after a crash sends neither channel twice.
 *
 * ── BOTH, EVEN WHEN ONE FAILS ───────────────────────────────────────────────────────────────────────
 * The app is tried first and the text after it, and a throw on one channel does not stop the other: it is that
 * channel's `held(error_before_send)` (every throw comes before the provider is called), never a skipped send on the
 * other. The text goes even when the app message was posted — D-ORC55 is "together", because 1 of 195 drivers
 * has the app today and an unread app message reaches nobody.
 *
 * ── THE ANSWER ──────────────────────────────────────────────────────────────────────────────────────
 * Per channel `sent · held(reason) · refused(reason) · uncertain` (`notifyChannelOutcome`), and `reached` when
 * either channel sent. A text held for quiet hours is the runner's to try again at its next wake; the app message
 * under the same id answers `replayed` then, and is not posted twice.
 */
export async function notifyDriver(
  admin: SupabaseClient,
  env: Env,
  texter: DriverLineTexter,
  ctx: { orgId: string; policyRef: string | null; carrier: string; now?: Date },
  raw: NotifyDriverInput,
): Promise<NotifyDriverOutcome> {
  const input = notifyDriverAction.input.parse(raw);
  const app = await oneChannel("app", input.messageId, () => messageDriver(admin, ctx, input));
  const sms = await oneChannel("sms", input.messageId, () => textDriver(admin, env, texter, ctx, input));
  return notifyDriverOutcome(app, sms);
}

/**
 * D-ORC110: what `notifyDriver` would come to, asked without sending — each channel's own precheck (the same
 * checks its send runs first), folded by `notifyWouldStop`. `wouldStop` null = it would reach the driver; else the
 * reason the runner records on Shadow's `would_act` step (`opted_out`, `quiet_hours`, `not_agreed`, `stopped` …).
 * `target` is who and which number the text would have gone to (D-ORC118), from the read the text's doors made.
 */
export async function notifyDriverPrecheck(
  admin: SupabaseClient,
  env: Env,
  texter: DriverLineTexter,
  ctx: { orgId: string; carrier: string; now?: Date },
  raw: NotifyDriverInput,
): Promise<{ wouldStop: string | null; target: TextShadowTarget }> {
  const input = notifyDriverAction.input.parse(raw);
  const app = await messageDriverPrecheck(admin, ctx, input);
  const sms = await textDriverShadow(admin, env, texter, ctx, input);
  return { wouldStop: notifyWouldStop(app, sms.stop), target: sms.target };
}

async function oneChannel(name: "app" | "sms", messageId: string, send: () => Promise<DriverSendOutcome>): Promise<DriverSendOutcome> {
  try {
    return await send();
  } catch (e) {
    console.error(`[notify_driver] ${name} failed before sending message=${messageId}: ${e instanceof Error ? e.message : e}`);
    // Every throw on either channel comes BEFORE its provider is called: the text's claim and the app's ledger row
    // are strict and written first, and a failure after the provider call is caught inside the action (`uncertain`)
    // or logged (the settle). So nothing went, and the next wake may try again — held, not uncertain (audit SHOULD-FIX).
    return { outcome: "held", reason: "error_before_send", communicationId: null };
  }
}
