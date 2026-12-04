import type { SupabaseClient } from "@supabase/supabase-js";
import { frameDriverText, normalisePhone, textDriverAction, type DriverSendOutcome, type TextDriverInput } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import type { DriverLineTexter } from "../driverLine.js";
import { smsSendClaimed } from "../communicationsSenders.js";
import { optedOutOf } from "./driverOptOutCheck.js";

/**
 * `messaging.text_driver` (ORC-M2, D-ORC18 amended 2026-12-02): a text on the driver-operations line — the
 * second channel, for a driver with no live app or an app message unread after the playbook's wait.
 *
 * Everything that makes a text allowed is the line's own, not restated here: the number's recorded consent,
 * its STOP, and the carrier's 9 am–8 pm are `driverLineTexter.send`'s checks (D-TR19), the one door onto that
 * number. This file adds the three things an unattended caller needs:
 *   · **Replay safety.** The ledger key is `driver_sms:<messageId>`, chosen before the call. The line writes the
 *     row FIRST, strict, and claims the send once (B3, 0715): a key already in the ledger, or a second run racing
 *     this one, is `replayed` and Telnyx is not called again. The read just below is only the cheap early answer.
 *   · **Held, not refused, out of hours.** The office's Send is refused outside 9-to-8; a playbook's text is
 *     HELD so the runner tries again in hours, not skipped.
 *   · **Codes, not sentences** — `DriverSendOutcome` — so the runner and the desk read one vocabulary.
 *   · **The driver's category opt-out** (ORC-M4, D-ORC37). The line's STOP is the NUMBER's; a driver who
 *     opted out of idle reminders (by STOP, or later in the app) is not texted one even on an agreed number.
 *     Checked after the replay check, so a text already sent still answers `replayed`.
 */
export async function textDriver(
  admin: SupabaseClient,
  env: Env,
  texter: DriverLineTexter,
  /** `carrier`: the carrier's name, which every worker text leads with (B6) — handed in, messaging may not import org. */
  ctx: { orgId: string; policyRef: string | null; carrier: string; now?: Date },
  raw: TextDriverInput,
): Promise<DriverSendOutcome> {
  const input = textDriverAction.input.parse(raw);
  const now = ctx.now ?? new Date();
  const dedupKey = `driver_sms:${input.messageId}`;

  const prior = await smsSendClaimed(admin, ctx.orgId, dedupKey);
  if (prior) return { outcome: "replayed", communicationId: prior };
  // B6: the carrier's name and how to stop go on every worker text, in code. No name, no text.
  if (!ctx.carrier.trim()) return { outcome: "refused", reason: "no_carrier_name", communicationId: null };
  const optedOut = await optedOutOf(admin, ctx.orgId, input.driverId, input.templateKey, null);
  if (optedOut) return { outcome: "opted_out", category: optedOut, communicationId: null };

  const { data: row, error } = await admin.from("drivers").select("id, phone")
    .eq("org_id", ctx.orgId).eq("id", input.driverId).maybeSingle();
  if (error) throw new Error(`drivers: ${error.message}`);
  const driver = row as { id: string; phone: string | null } | null;
  if (!driver) return { outcome: "refused", reason: "unknown_driver", communicationId: null };
  const phone = normalisePhone(driver.phone);
  if (!phone) return { outcome: "refused", reason: "no_phone", communicationId: null };

  const r = await texter.send(admin, env, ctx.orgId, phone, frameDriverText(ctx.carrier, input.text), now, {
    driverId: driver.id, caseId: input.caseId, runId: input.runId, actionId: input.actionId,
    templateKey: input.templateKey, authorKind: "policy", authorRef: ctx.policyRef, sourceKey: dedupKey,
  });
  if (r.ok) return { outcome: "sent", communicationId: r.communicationId };
  switch (r.reason) {
    case "quiet_hours":
      return { outcome: "held", reason: "quiet_hours", communicationId: null };
    case "uncertain":
      return { outcome: "uncertain", communicationId: r.communicationId };
    case "replayed":
      return { outcome: "replayed", communicationId: r.communicationId };
    case "stopped":
    case "not_agreed":
    case "texting_off":
      return { outcome: "refused", reason: r.reason, communicationId: null };
    default:
      return { outcome: "refused", reason: "provider_refused", communicationId: r.communicationId };
  }
}
