// src/orchestration/ — the idle-text send (docs/plans/maintenance/IDLE-TEXTS-PLAN.md IT5, D-IT5, D-IT7):
// what On does where Watch only records. Composed from each owner's exported interface — the live truck
// from samsara, the driver line from messaging, the record from idle — so no table is named here.
import type { SupabaseClient } from "@supabase/supabase-js";
import { stillIdlingAtSend, type IdleTextHold, type IdleTextKind } from "@silvicom/shared";
import type { Env } from "../env.js";
import { recordIdleText } from "../modules/idle/index.js";
import { driverLineTexter } from "../modules/messaging/index.js";
import { orgTimezone } from "../modules/org/index.js";
import { readVehicleNow } from "../modules/samsara/index.js";

export interface IdleSend {
  episodeId: string;
  startedAt: { lat: number; lng: number };
  samsaraVehicleId: string | null;
  driverId: string | null;
  phone: string;
  kind: IdleTextKind;
  body: string;
}

export type IdleSendOutcome =
  | { kind: "sent"; recorded: boolean }
  /** The line refused or failed it: recorded as failed, the stop held `send_failed`. */
  | { kind: "failed"; recorded: boolean }
  /** Not sent: the re-check said no, or could not say (D-IT5). Nothing is recorded but the stop's hold. */
  | { kind: "held"; hold: IdleTextHold };

/** The texter as app.ts builds it: the carrier's zone is the org module's, handed in (lint:boundaries). */
const texter = driverLineTexter(orgTimezone);

/**
 * One text, On mode. Seconds before it goes, Samsara is asked again where the truck is and what its engine
 * does (D-IT5): a driver who turned the engine off in the minute since the decision is not texted to turn
 * it off. A live read that fails holds as "no live data" — never a send on the stored row.
 *
 * The line then checks the number's own consent and STOP (`driverLineTexter.send`), the one place every
 * driver-line text passes, so an idle text can never reach a number the office's training texts could not.
 */
export async function sendIdleText(admin: SupabaseClient, env: Env, orgId: string, t: IdleSend, now: Date): Promise<IdleSendOutcome> {
  if (!t.samsaraVehicleId) return { kind: "held", hold: "stale_position" };
  let live;
  try {
    live = await readVehicleNow(admin, env, orgId, t.samsaraVehicleId);
  } catch (e) {
    console.error(`[idle-texts] live re-check failed for org ${orgId} — not sent:`, e instanceof Error ? e.message : e);
    return { kind: "held", hold: "stale_position" };
  }
  if (!stillIdlingAtSend(t.startedAt, live, now)) return { kind: "held", hold: "stopped_before_text" };

  const r = await texter.send(admin, env, orgId, t.phone, t.body, now);
  const recorded = await recordIdleText(admin, orgId, {
    episodeId: t.episodeId,
    driverId: t.driverId,
    kind: t.kind,
    mode: r.ok ? "sent" : "failed",
    phone: t.phone,
    body: t.body,
    error: r.detail,
    now: now.toISOString(),
  });
  return r.ok ? { kind: "sent", recorded } : { kind: "failed", recorded };
}
