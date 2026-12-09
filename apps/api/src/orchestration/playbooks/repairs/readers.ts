// The repairs detector's readers, from the modules that own each table (RW-R1b): the warnings are the Samsara
// collector's (`listActiveWarnings`), the units the roster's (`readSamsaraSubjects`), the module switch the
// entitlement gate's (`orgModuleSet`, the same cached `org_module_enabled` read every route makes), and the
// switches the ops engine's, and the door roadrepair's (`openBreakdownAsPolicy`, 0740 + 0746, D-RW39).
import type { SupabaseClient } from "@supabase/supabase-js";
import { REPAIRS_PLAYBOOK_KEY } from "@silvicom/shared";
import { orgModuleSet } from "../../../middleware/requireModule.js";
import type { OpsStore } from "../../../modules/ops/index.js";
import { openBreakdownAsPolicy } from "../../../modules/roadrepair/index.js";
import { readSamsaraSubjects } from "../../../modules/roster/index.js";
import { listActiveWarnings, readTireSignals, readTrailerAirStandings } from "../../../modules/samsara/index.js";
import { readTruckTireJobs } from "../tires/index.js";
import type { RepairsDetectorDeps } from "./detector.js";
import { TIRE_HANDOFF_EPISODE_KINDS, type TireDetectorDeps } from "./tireDetector.js";

export function repairsDetectorReaders(admin: SupabaseClient, store: Pick<OpsStore, "readSwitches">): RepairsDetectorDeps {
  return {
    readSwitches: (orgId) => store.readSwitches(orgId, REPAIRS_PLAYBOOK_KEY),
    roadrepairOn: async (orgId) => (await orgModuleSet(admin, orgId, ["roadrepair"])).has("roadrepair"),
    listActiveWarnings: (orgId, kinds) => listActiveWarnings(admin, orgId, kinds),
    readUnits: (orgId, ids) => readSamsaraSubjects(admin, orgId, { ...ids, driverSamsaraIds: [] }),
    openFromSignal: (orgId, policy, input) => openBreakdownAsPolicy(admin, orgId, policy, input),
  };
}

/**
 * RW-R1t: the tire detector's readers (D-RW42) — the samsara module's two exported tire readers and the tire
 * playbook's `readTruckTireJobs`; no tire table is named in lane R. `readTireSignals` returns open episodes and those
 * ended since `sinceIso`; passing `now` keeps it to the open ones (`tireHandoff` skips ended episodes either way).
 */
export function repairsTireReaders(admin: SupabaseClient, store: Pick<OpsStore, "readSwitches">): TireDetectorDeps {
  const base = repairsDetectorReaders(admin, store);
  return {
    readSwitches: base.readSwitches,
    roadrepairOn: base.roadrepairOn,
    openFromSignal: base.openFromSignal,
    readOpenEpisodes: async (orgId, now) => (await readTireSignals(admin, orgId, TIRE_HANDOFF_EPISODE_KINDS, now.toISOString())).episodes,
    readTireJobs: (orgId, vehicleIds, fromIso, toIso) => readTruckTireJobs(admin, orgId, vehicleIds, fromIso, toIso),
    readTrailerStandings: async (orgId, now) => (await readTrailerAirStandings(admin, orgId, now)).standings,
  };
}
