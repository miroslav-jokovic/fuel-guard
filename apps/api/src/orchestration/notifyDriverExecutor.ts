// The `messaging.notify_driver` executor (OPERATIONS-ORCHESTRATOR-PLAN ORC-K3 lane M's line, D-ORC65, D-ORC110).
// Here, in orchestration/, because it composes three owners the runner may not import: messaging's send, org's
// carrier name (B6: every worker text leads with it), and the zones of the truck's state (D-ORC74, the line's own
// `driverLineZones`, so the deferral's time is the instant the line itself will open).
//
// ── WHAT IT ADDS TO `notifyDriver`, AND NOTHING ELSE ─────────────────────────────────────────────────────
// Every door — consent grant for the number, STOP, category opt-out, live app, quiet hours — is the channel's own,
// unchanged (`notifyDriver` → `messageDriver` / `textDriver` → `driverLineTexter`). This file only says what the
// answer means to the runner (`opsExecutionOfNotify`) and gives Shadow the same doors read-only (`precheck`).
//
// ── IDEMPOTENT THROUGH THE OPS ACTION ────────────────────────────────────────────────────────────────────
// The request's `messageId` is chosen by the playbook from the run (`idlingMessageId(run.id, kind)`), and each
// channel keys its ledger row on it (`driver_app:<id>`, `driver_sms:<id>`, claimed BEFORE the provider, B3). The
// ops action's own id goes on both rows (`actionId`), so a re-claimed run that replays this action after a crash
// answers `replayed` on each channel and sends nothing twice — the runner's "sends nothing twice" rule, kept by
// the ledger, not by this file remembering anything.
import { nextSmsWindow, type NotifyDriverInput, type NotifyDriverOutcome } from "@silvicom/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { driverLineTexter, notifyDriver, notifyDriverPrecheck, type DriverLineTexter } from "../modules/messaging/index.js";
import type { OpsActionExecutor, OpsExecution } from "../modules/ops/index.js";
import { getCarrierIdentity } from "../modules/org/index.js";
import { driverLineZones } from "./driverLineZones.js";

/** A text held because our own database failed before the provider (nothing went) is tried again this soon. */
export const NOTIFY_RETRY_AFTER_ERROR_MS = 5 * 60_000;

export interface NotifyDriverExecutorDeps {
  texter: DriverLineTexter;
  carrierName: (admin: SupabaseClient, orgId: string) => Promise<string>;
  zones: (admin: SupabaseClient, orgId: string, driverId: string, now: Date) => Promise<string[]>;
  now?: () => Date;
}

/** The production wiring: the driver line as app.ts builds it, org's carrier name, the truck's zones. */
export function notifyDriverExecutorFor(env: Env): OpsActionExecutor {
  return notifyDriverExecutor(getSupabaseAdmin(env), env, {
    texter: driverLineTexter(driverLineZones),
    carrierName: async (admin, orgId) => {
      const c = await getCarrierIdentity(admin, orgId);
      return "name" in c ? c.name : "";
    },
    zones: (admin, orgId, driverId, now) => driverLineZones(admin, orgId, driverId, now),
  });
}

export function notifyDriverExecutor(admin: SupabaseClient, env: Env, deps: NotifyDriverExecutorDeps): OpsActionExecutor {
  const clock = deps.now ?? (() => new Date());
  return {
    async execute(a) {
      const now = clock();
      const request = a.request as NotifyDriverInput;
      // The ops action's id on both ledger rows, unless the playbook already named one.
      const input: NotifyDriverInput = { ...request, actionId: request.actionId ?? a.actionId };
      const carrier = await deps.carrierName(admin, a.orgId);
      const out = await notifyDriver(admin, env, deps.texter, { orgId: a.orgId, policyRef: a.principal ?? null, carrier, now }, input);
      return opsExecutionOfNotify(out, {
        quietHoursEnd: async () => nextSmsWindow(now, await deps.zones(admin, a.orgId, input.driverId, now)).toISOString(),
        retryAt: new Date(now.getTime() + NOTIFY_RETRY_AFTER_ERROR_MS).toISOString(),
      });
    },
    // D-ORC110: Shadow asks the same doors without sending. `actionId` is the runner's "shadow" there, never a row's.
    async precheck(a) {
      const carrier = await deps.carrierName(admin, a.orgId);
      return notifyDriverPrecheck(admin, env, deps.texter, { orgId: a.orgId, carrier, now: clock() }, a.request as NotifyDriverInput);
    },
  };
}

/**
 * A `notify_driver` outcome in the runner's words (D-ORC38, D-ORC65), the sibling of `opsExecutionOfDriverSend`:
 * - opted out of the category → `held(opted_out)`: recorded, GRAY, no attempt spent (D-ORC37);
 * - a channel HELD → `deferred`, even when the other one sent — D-ORC55 is "together", and the retry is safe because
 *   the sent channel answers `replayed`. Out of hours waits for the window at the truck (`nextSmsWindow` of the
 *   line's own zones); `error_before_send` (nothing went) waits `NOTIFY_RETRY_AFTER_ERROR_MS`;
 * - reached on either channel → `succeeded`, both channels' outcomes in the result;
 * - else any `uncertain` → `unknown`: recorded `unverified`, never resent (D-ORC15);
 * - else both refused → `failed`, naming each channel's reason.
 */
export async function opsExecutionOfNotify(
  out: NotifyDriverOutcome,
  when: { quietHoursEnd: () => Promise<string>; retryAt: string },
): Promise<OpsExecution> {
  const channels = [out.app, out.sms];
  if (channels.some((c) => c.outcome === "refused" && c.reason === "opted_out") && !out.reached) return { kind: "held", reason: "opted_out" };
  const held = channels.find((c) => c.outcome === "held");
  if (held?.outcome === "held") {
    if (held.reason === "quiet_hours") return { kind: "deferred", until: await when.quietHoursEnd(), reason: "quiet_hours" };
    return { kind: "deferred", until: when.retryAt, reason: held.reason };
  }
  if (out.reached) return { kind: "succeeded", result: { app: out.app, sms: out.sms, reached: true } };
  if (channels.some((c) => c.outcome === "uncertain")) return { kind: "unknown", error: `uncertain (app ${out.app.outcome}, sms ${out.sms.outcome})` };
  const why = (c: NotifyDriverOutcome["app"]) => (c.outcome === "refused" ? c.reason : c.outcome);
  return { kind: "failed", error: `refused: app ${why(out.app)}, sms ${why(out.sms)}` };
}
