// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). The orchestrator's rails that need
// other modules' facts (OPERATIONS-ORCHESTRATOR-PLAN §4b, ORC-K6), composed here because the engine (`modules/ops`)
// imports no other module (D-ORC1): the runner is handed these functions, as it is handed playbooks and executors.
//
// ── D-ORC35: ONE SUPPRESSION, ASKED BEFORE EVERY DRIVER-FACING ACTION ──────────────────────────────────
// `subjectSuppression(orgId, vehicleId, driverId, now)` holds the message for any of:
// - `in_shop` — an open follow-up on the truck snoozed `unit_in_shop` with its date ahead, read through lane C's
//   own `vehicleInShop` (D-ORC10). The desk is where a person says so; the engine asks it, never `follow_ups`.
// - `inactive` — the truck is not in service (`isInServiceVehicleStatus`, the roster's one rule) or the TMS is
//   winding it down (D-DB11). The roster's read (`readFleetIdentities`) answers it; a truck the roster does not
//   know is inactive — a message about a truck nobody operates reaches nobody useful.
// - `driving` — the DRIVER's newest ELD duty status is `driving`: 49 CFR 392.80 forbids a carrier to allow or
//   require texting while driving, and FMCSA's driving covers a truck stopped in traffic with the engine on
//   (plan §3, 2026-12-03). Read from the HOS seats the idle playbook already reads (samsara's `readHosSeats`, the
//   collector's copy of the ELD), mapped from Samsara's driver id to ours by the roster (`readSamsaraSubjects`).
//   No seat for the driver is not `driving`: an unknown status is the harm checker's to count as unchecked.
// Each check is asked only when the one before it said nothing, so a truck in the shop costs one read.
import { isInServiceVehicleStatus, normalizeHosStatus } from "@silvicom/shared";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { vehicleInShop } from "../modules/followups/index.js";
import type { OpsRunnerInputs, OpsSuppressionReader } from "../modules/ops/index.js";
import { readFleetIdentities, readSamsaraSubjects } from "../modules/roster/index.js";
import { readHosSeats, samsaraDeferralOf } from "../modules/samsara/index.js";
import type { SupabaseClient } from "@supabase/supabase-js";

export function subjectSuppression(admin: SupabaseClient): OpsSuppressionReader {
  return async (orgId, { vehicleId, driverId }, now) => {
    if (vehicleId) {
      const shop = (await vehicleInShop(admin, orgId, [vehicleId], now)).get(vehicleId);
      if (shop) return { hold: "in_shop", detail: { until: shop.until, followUpId: shop.followUpId } };
      const truck = (await readFleetIdentities(admin, orgId)).byVehicleId.get(vehicleId);
      if (!truck || !isInServiceVehicleStatus(truck.status) || truck.windingDown) {
        return { hold: "inactive", detail: { status: truck?.status ?? null, windingDown: truck?.windingDown ?? null } };
      }
    }
    if (driverId) {
      const seats = await readHosSeats(admin, orgId);
      const subjects = await readSamsaraSubjects(admin, orgId, { vehicleSamsaraIds: [], trailerSamsaraIds: [], driverSamsaraIds: [...new Set(seats.map((s) => s.samsaraDriverId))] });
      const newest = seats
        .filter((s) => subjects.driversBySamsaraId.get(s.samsaraDriverId)?.id === driverId)
        .reduce<(typeof seats)[number] | null>((m, s) => (!m || s.fetchedAt > m.fetchedAt ? s : m), null);
      if (newest && normalizeHosStatus(newest.dutyStatus) === "driving") return { hold: "driving", detail: { dutyStatusAt: newest.fetchedAt } };
    }
    return null;
  };
}

/** The rails `startOrchestrator` hands the runner (opsRegistry.ts): the suppression and lane M's deferral reader. */
export function opsRails(env: Env): Pick<OpsRunnerInputs, "suppression" | "deferralOf"> {
  return { suppression: subjectSuppression(getSupabaseAdmin(env)), deferralOf: samsaraDeferralOf };
}
