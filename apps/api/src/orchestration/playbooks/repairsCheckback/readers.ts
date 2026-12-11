// RW-R5 slice 2: the check-back's production readers, and its run starter for the five-minute pass (D-RW85).
import type { SupabaseClient } from "@supabase/supabase-js";
import { REPAIRS_CHECKBACK_TEMPLATE } from "@silvicom/shared";
import type { OpsStore } from "../../../modules/ops/index.js";
import { readRunTextReply } from "../../../modules/messaging/index.js";
import { listRepairClosesForCheckback, readBreakdown } from "../../../modules/roadrepair/index.js";
import { readFleetIdentities, readUnitSamsaraId } from "../../../modules/roster/index.js";
import { repairsCheckbackRuntime, repairsCheckbackWindow, startRepairsCheckbackRuns, type RepairsCheckbackDeps } from "./runtime.js";

export function repairsCheckbackReaders(admin: SupabaseClient): RepairsCheckbackDeps {
  return {
    readCase: (orgId, id) => readBreakdown(admin, orgId, id),
    readTruck: async (orgId, vehicleId) => {
      const t = (await readFleetIdentities(admin, orgId)).byVehicleId.get(vehicleId);
      return t ? { unitNumber: t.unitNumber, driverId: t.driver?.id ?? null } : null;
    },
    readSamsaraId: async (orgId, vehicleId) => (await readUnitSamsaraId(admin, orgId, { kind: "truck", id: vehicleId }))?.samsaraId ?? null,
    readReply: (orgId, runId) => readRunTextReply(admin, orgId, runId, REPAIRS_CHECKBACK_TEMPLATE),
  };
}

export const repairsCheckbackRuntimeFor = (admin: SupabaseClient) => repairsCheckbackRuntime(repairsCheckbackReaders(admin));

/**
 * One org's check-back starts: a run per truck case closed `repaired_in_shop` one to seven days ago, none twice
 * (`startSourceRuns`; off = nothing started). The caller holds the `roadrepair` module gate (D-RW18), as the road
 * worker's own starter does.
 */
export async function startRepairsCheckbackRunsForOrg(admin: SupabaseClient, store: OpsStore, orgId: string, now: Date): Promise<{ started: number }> {
  const w = repairsCheckbackWindow(now);
  return startRepairsCheckbackRuns(store, orgId, await listRepairClosesForCheckback(admin, orgId, w.fromIso, w.toIso));
}
