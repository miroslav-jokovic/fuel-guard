import type { SupabaseClient } from "@supabase/supabase-js";
import { notifyDriverAction, notifyDriverOutcome, type DriverSendOutcome, type NotifyDriverInput, type NotifyDriverOutcome } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import type { DriverLineTexter } from "../driverLine.js";
import { messageDriver } from "./messageDriver.js";
import { textDriver } from "./textDriver.js";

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
 * channel's `uncertain` (the action may have written its ledger row before failing), never a skipped send on the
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
  ctx: { orgId: string; policyRef: string | null; now?: Date },
  raw: NotifyDriverInput,
): Promise<NotifyDriverOutcome> {
  const input = notifyDriverAction.input.parse(raw);
  const app = await oneChannel("app", input.messageId, () => messageDriver(admin, ctx, input));
  const sms = await oneChannel("sms", input.messageId, () => textDriver(admin, env, texter, ctx, input));
  return notifyDriverOutcome(app, sms);
}

async function oneChannel(name: "app" | "sms", messageId: string, send: () => Promise<DriverSendOutcome>): Promise<DriverSendOutcome> {
  try {
    return await send();
  } catch (e) {
    console.error(`[notify_driver] ${name} failed message=${messageId}: ${e instanceof Error ? e.message : e}`);
    return { outcome: "uncertain", communicationId: null };
  }
}
