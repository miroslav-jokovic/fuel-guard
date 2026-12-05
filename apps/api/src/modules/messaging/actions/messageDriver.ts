import type { SupabaseClient } from "@supabase/supabase-js";
import { isDriverAppLive, messageDriverAction, type DriverSendOutcome, type MessageDriverInput } from "@silvicom/shared";
import { recordCommunication, recordCommunicationEvent } from "../communications.js";
import { redactLinks } from "../communicationsSenders.js";
import { lastAppCheckIns } from "../notify.js";
import { optedOutOf } from "./driverOptOutCheck.js";
import { postPolicyMessage } from "./driverThread.js";

/**
 * `messaging.message_driver` (ORC-M2, D-ORC18 amended 2026-12-02): a message in the driver's own thread in our
 * driver app, plus a push. The first channel the orchestrator uses for a driver.
 *
 * ── Order, and what each step makes true ────────────────────────────────────────────────────────
 * 0. The driver has not opted out of the message's category (ORC-M4, D-ORC37; the category is the template
 *    key's namespace, `driverMessageCategory`). Otherwise `opted_out` before anything is written. A message
 *    already in the ledger is a replay and passes: it went out before the opt-out, and saying otherwise
 *    would tell the runner a sent message was never sent.
 * 1. The driver is this org's and has a LIVE app: a login whose app checked in within DRIVER_APP_LIVE_DAYS.
 *    Otherwise refused before anything is written — the caller's next channel is SMS (`nextDriverChannel`).
 * 2. The ledger row is written FIRST, as `queued`, keyed by the message id (D-ORC14: the key is persisted
 *    before the call). Strict: if the ledger cannot record it, nothing is sent.
 * 3. The thread row is posted with that same id, so a replay collides and posts nothing, and the push is
 *    deduped on it too. Then the `sent` fact, carrying the thread and the push's notification row — which is
 *    how the settle tier finds the push outcome and the read marker later (D-ORC15).
 * A database error after step 2 is `uncertain`: the settle tier finds the row or, after 10 minutes, reports
 * it `unverified`. It is never re-sent by this function.
 *
 * Reads are all org-scoped; the service role bypasses RLS, so this file filters every query itself.
 */
export async function messageDriver(
  admin: SupabaseClient,
  ctx: { orgId: string; policyRef: string | null; now?: Date },
  raw: MessageDriverInput,
): Promise<DriverSendOutcome> {
  const input = messageDriverAction.input.parse(raw);
  const now = ctx.now ?? new Date();
  const pre = await appPreflight(admin, ctx.orgId, input, `driver_app:${input.messageId}`, now);
  if ("stop" in pre) return pre.stop;
  const driver = pre.driver;

  const communicationId = await recordCommunication(admin, {
    orgId: ctx.orgId, channel: "driver_app", direction: "outbound", counterpartKind: "driver", driverId: driver.id,
    caseId: input.caseId, runId: input.runId, actionId: input.actionId, templateKey: input.templateKey,
    // The thread keeps the words as sent; the ledger is kept forever, so a link is kept as its site only.
    body: redactLinks(input.text), provider: "silvicom", providerMessageId: input.messageId,
    dedupKey: `driver_app:${input.messageId}`, authorKind: "policy", authorRef: ctx.policyRef,
    firstEvent: "queued", occurredAt: now.toISOString(),
  }, { strict: true });

  let post;
  try {
    post = await postPolicyMessage(admin, ctx.orgId, { id: driver.id, userId: driver.user_id }, input.messageId, input.text);
  } catch (e) {
    console.error(`[message_driver] post failed message=${input.messageId}: ${e instanceof Error ? e.message : e}`);
    return { outcome: "uncertain", communicationId };
  }
  if (!post.posted) return { outcome: "replayed", communicationId };

  if (communicationId) {
    await recordCommunicationEvent(admin, {
      orgId: ctx.orgId, communicationId, kind: "sent", occurredAt: now.toISOString(), eventKey: "app:posted",
      detail: { threadId: post.threadId, notificationId: post.notificationId },
    });
  }
  return { outcome: "sent", communicationId };
}

/**
 * Shadow's question (D-ORC110): what `messageDriver` would answer, without writing the ledger row or posting. The
 * same checks, from the one function below. Null = it would go.
 */
export async function messageDriverPrecheck(admin: SupabaseClient, ctx: { orgId: string; now?: Date }, raw: MessageDriverInput): Promise<DriverSendOutcome | null> {
  const input = messageDriverAction.input.parse(raw);
  const pre = await appPreflight(admin, ctx.orgId, input, null, ctx.now ?? new Date());
  return "stop" in pre ? pre.stop : null;
}

/** The app channel's doors, in order: the category opt-out (D-ORC37), the driver, their login, a live app. */
async function appPreflight(
  admin: SupabaseClient,
  orgId: string,
  input: { driverId: string; templateKey: string | null },
  ledgerKey: string | null,
  now: Date,
): Promise<{ stop: DriverSendOutcome } | { driver: { id: string; user_id: string } }> {
  const optedOut = await optedOutOf(admin, orgId, input.driverId, input.templateKey, ledgerKey);
  if (optedOut) return { stop: { outcome: "opted_out", category: optedOut, communicationId: null } };

  const { data: row, error } = await admin.from("drivers").select("id, user_id")
    .eq("org_id", orgId).eq("id", input.driverId).maybeSingle();
  if (error) throw new Error(`drivers: ${error.message}`);
  const driver = row as { id: string; user_id: string | null } | null;
  if (!driver) return { stop: { outcome: "refused", reason: "unknown_driver", communicationId: null } };
  if (!driver.user_id) return { stop: { outcome: "refused", reason: "no_app_login", communicationId: null } };
  const seen = (await lastAppCheckIns(admin, orgId, [driver.user_id])).get(driver.user_id);
  if (!isDriverAppLive(seen, now)) return { stop: { outcome: "refused", reason: "no_live_app", communicationId: null } };
  return { driver: { id: driver.id, user_id: driver.user_id } };
}
