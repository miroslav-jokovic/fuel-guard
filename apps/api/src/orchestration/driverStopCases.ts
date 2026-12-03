// src/orchestration/ — the sanctioned home of cross-module chains (P1.8): messaging's driver line hears a STOP,
// followups' capability opens the case. Neither module imports the other (lint:boundaries).
import type { SupabaseClient } from "@supabase/supabase-js";
import { openCaseAction, type OpenDriverStopCaseInput } from "@silvicom/shared";
import { writeAudit } from "../lib/audit.js";
import { openCaseExecutor, type OpenCaseExecutor } from "../modules/followups/index.js";
import type { DriverLineStop } from "../modules/messaging/index.js";

/**
 * Q-ORC22 (OPERATIONS-ORCHESTRATOR-PLAN, ruled 2026-12-03): every STOP on the driver line opens ONE follow-up case
 * for the people who manage the driver — "replied STOP to ___" — through `followups.open_case` (D-ORC40), never
 * an insert of its own. One open case per driver per stopped category (followUpStopCase.ts, D-ORC8): a second
 * STOP to the same kind of text attaches to it.
 *
 * ── AFTER THE STOP, NEVER ABLE TO UNDO IT ──────────────────────────────────────────────────────────
 * The STOP has already ended the texts and recorded the category opt-out when this runs (`handleDriverLineInboundSms`).
 * A case that cannot open is logged and the webhook still answers ok: a 500 would make Telnyx re-deliver a STOP
 * that already stands.
 *
 * ── A DRIVER WITH NO SAMSARA ID OPENS NOTHING — A NAMED GAP, NOT A DETOUR ──────────────────────────
 * The desk keys a driver case by Samsara's id (0653 D-WD4, `subject_samsara_id`); a roster driver Samsara does not
 * know (a new hire texted a training link) has none, and keying the case by our own id would show the driver as
 * "not in roster". Logged as `[driver-texts] STOP case not opened`, and raised as Q-ORC24 in the plan rather than
 * routed around.
 */
export async function openDriverStopCases(
  admin: SupabaseClient,
  stops: readonly DriverLineStop[],
  inboundId: string,
  at: Date,
  executor: OpenCaseExecutor = openCaseExecutor(admin),
): Promise<number> {
  let opened = 0;
  for (const s of stops) {
    if (!s.samsaraDriverId) {
      console.warn("[driver-texts] STOP case not opened: the driver has no Samsara id", { orgId: s.orgId, driverId: s.driverId, stoppedCategory: s.stoppedCategory });
      continue;
    }
    const request: OpenDriverStopCaseInput = {
      driverStop: { stoppedCategory: s.stoppedCategory },
      subjectKey: s.samsaraDriverId,
      subjectName: s.driverName,
      at: at.toISOString(),
    };
    const out = await executor.execute({ orgId: s.orgId, actionId: `stop:${inboundId || at.getTime()}`, idempotencyKey: `stop:${inboundId || at.getTime()}:${s.orgId}`, request });
    if (out.kind !== "succeeded") {
      console.error("[driver-texts] STOP case not opened", { orgId: s.orgId, driverId: s.driverId, outcome: out.kind, error: "error" in out ? out.error : undefined });
      continue;
    }
    const result = out.result as { caseId: string; how: string };
    if (result.how === "opened") {
      opened += 1;
      // The driver's own act: no office actor. The action the capability declares, read from it.
      await writeAudit(admin, { orgId: s.orgId, actorId: null, action: openCaseAction.auditAction, entity: "follow_ups", entityId: result.caseId, meta: { by: "driver_stop", driverId: s.driverId, stoppedCategory: s.stoppedCategory } });
    }
  }
  return opened;
}
