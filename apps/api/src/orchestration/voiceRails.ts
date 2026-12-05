// src/orchestration/ — the automated call's rails (ORC-V1, OPERATIONS-ORCHESTRATOR-PLAN §7.1, checklist A), composed
// here because each fact belongs to another module and messaging may import none of them (lint:boundaries):
//   · the ELD duty status — the same D-ORC35/D-ORC71 read every driver-facing action is asked (`subjectSuppression`);
//   · the truck's speed — samsara's newest position for the driver's truck (roster says which truck);
//   · the time zones — `driverLineZones`, the one D-ORC74 rule SMS already uses;
//   · the kill switch — the engine's global switch and the carrier's cap (ops' `readSwitches`, O1's drill).
// And `messaging.call_driver`'s executor for the runner (ORC-K6's seam), with its Shadow precheck (D-ORC110).
import { HOS_FRESH_MS, orgPlaybookMode, type CallDriverInput, type CallDriverOutcome } from "@silvicom/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { callDriver, callDriverPrecheck, type CallRails } from "../modules/messaging/index.js";
import { supabaseOpsStore, type OpsActionExecutor, type OpsExecution } from "../modules/ops/index.js";
import { readFleetIdentities } from "../modules/roster/index.js";
import { readVehiclePositions } from "../modules/samsara/index.js";
import { driverLineZones } from "./driverLineZones.js";
import { subjectSuppression } from "./opsRails.js";

/** The org-cap row's key in `ops_playbook_settings` (0691): reading it as a playbook returns the cap twice. */
const ORG_CAP_KEY = "*";

export function voiceRails(admin: SupabaseClient): CallRails {
  const suppression = subjectSuppression(admin);
  return {
    async switchedOff(orgId) {
      try {
        const sw = await supabaseOpsStore(admin).readSwitches(orgId, ORG_CAP_KEY);
        return sw.globalDisabled || orgPlaybookMode(null, sw.orgCap) === "off";
      } catch (e) {
        console.error(`[voice] switch read failed org=${orgId} — treated as off: ${e instanceof Error ? e.message : e}`);
        return true; // a kill switch that fails open is not one
      }
    },
    async duty(orgId, driverId, now) {
      const s = await suppression(orgId, { vehicleId: null, driverId }, now);
      if (s?.hold === "driving") return "driving";
      if (s?.hold === "duty_unknown") return "unknown";
      return "not_driving";
    },
    async speedMph(orgId, driverId, vehicleId, now) {
      const trucks = vehicleId
        ? [vehicleId]
        : [...(await readFleetIdentities(admin, orgId)).byVehicleId.values()].filter((v) => v.driver?.id === driverId || v.coDriver?.id === driverId).map((v) => v.vehicleId);
      if (trucks.length === 0) return null;
      const { rows } = await readVehiclePositions(admin, orgId);
      let fastest = 0;
      for (const t of trucks) {
        const p = rows.find((r) => r.vehicle_id === t); // newest first
        // A position older than the duty status's own bound says nothing about whether the truck moves now.
        if (!p || p.speed_mph === null || now.getTime() - Date.parse(p.sampled_at) > HOS_FRESH_MS) return null;
        fastest = Math.max(fastest, p.speed_mph);
      }
      return fastest;
    },
    zones: (orgId, driverId, now) => driverLineZones(admin, orgId, driverId, now),
  };
}

/** The call's answer in the runner's words. A hold is not deferred: the run's next rung decides, never a redial loop. */
export function opsExecutionOfCall(out: CallDriverOutcome): OpsExecution {
  switch (out.outcome) {
    case "dialled":
    case "replayed":
      return { kind: "succeeded", result: { outcome: out.outcome, communicationId: out.communicationId } };
    case "uncertain":
      return { kind: "unknown", error: `uncertain (communication ${out.communicationId})` };
    case "opted_out":
      return { kind: "held", reason: "opted_out" };
    case "held":
      return { kind: "failed", error: `held: ${out.reason}` };
    case "refused":
      return { kind: "failed", error: `refused: ${out.reason}` };
  }
}

/** `messaging.call_driver` for the runner. No playbook plans it in V1 (idling's third rung is V2's); it is here so the
 *  Shadow precheck and the runner's "no_executor" hold both say the truth the day one does. */
export function callDriverExecutor(env: Env): OpsActionExecutor {
  const admin = getSupabaseAdmin(env);
  const rails = voiceRails(admin);
  const input = (a: { request: Record<string, unknown>; actionId: string }) => ({ ...(a.request as CallDriverInput), actionId: a.actionId });
  return {
    async execute(a) {
      return opsExecutionOfCall(await callDriver(admin, env, { orgId: a.orgId, policyRef: a.principal ?? null, rails }, input(a)));
    },
    precheck: (a) => callDriverPrecheck(admin, env, { orgId: a.orgId, policyRef: a.principal ?? null, rails }, input(a)),
  };
}
