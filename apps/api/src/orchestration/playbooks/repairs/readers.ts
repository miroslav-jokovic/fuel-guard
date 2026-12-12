// The repairs detector's readers, from the modules that own each table (RW-R1b): the warnings are the Samsara
// collector's (`listActiveWarnings`), the units the roster's (`readSamsaraSubjects`), the module switch the
// entitlement gate's (`orgModuleSet`, the same cached `org_module_enabled` read every route makes), and the
// switches the ops engine's, and the door roadrepair's (`openBreakdownAsPolicy`, 0740 + 0746, D-RW39).
import type { SupabaseClient } from "@supabase/supabase-js";
import { REPAIRS_AT_SHOP, REPAIRS_CASES_KEY } from "@silvicom/shared";
import { orgModuleSet } from "../../../middleware/requireModule.js";
import type { OpsStore } from "../../../modules/ops/index.js";
import type { Env } from "../../../env.js";
import { readTrailersOnLoads } from "../../../modules/loads/index.js";
import { readCompletedOrdersForCases } from "../../../modules/maintenance/index.js";
import { linkBreakdownRepeatAsPolicy, listBreakdowns, openBreakdownAsPolicy, readBreakdown, readRecentRepairCase } from "../../../modules/roadrepair/index.js";
import { readSamsaraSubjects, readUnitSamsaraId } from "../../../modules/roster/index.js";
import { listActiveWarnings, readDvirDefectTypeLabels, readTireSignals, readTrailerAirStandings } from "../../../modules/samsara/index.js";
import { readTruckTireJobs } from "../tires/index.js";
import type { RepairsDetectorDeps } from "./detector.js";
import { gatherRepairsFacts, repairsGatherReaders } from "./gather.js";
import { repairsRuntime, repairsWorker, startRepairsRuns } from "./runtime.js";
import { TIRE_HANDOFF_EPISODE_KINDS, type TireDetectorDeps } from "./tireDetector.js";
import { startRepairsCheckbackRunsForOrg } from "../repairsCheckback/readers.js";

export function repairsDetectorReaders(admin: SupabaseClient, store: Pick<OpsStore, "readSwitches">, env: Env): RepairsDetectorDeps {
  return {
    // RW-R5 slice 3 (D-RW81): the DVIR type labels for the VMRS table, the unit's recent repair, and 0774's link door.
    readDefectTypeLabels: (orgId) => readDvirDefectTypeLabels(admin, env, orgId),
    readRecentRepair: (orgId, unit, since) => readRecentRepairCase(admin, orgId, unit, since),
    linkRepeat: (orgId, policy, id, prior, system) => linkBreakdownRepeatAsPolicy(admin, orgId, policy, id, prior, system),
    readSwitches: (orgId) => store.readSwitches(orgId, REPAIRS_CASES_KEY), // R#3: the detectors' own switch
    roadrepairOn: async (orgId) => (await orgModuleSet(admin, orgId, ["roadrepair"])).has("roadrepair"),
    listActiveWarnings: (orgId, kinds) => listActiveWarnings(admin, orgId, kinds),
    readUnits: (orgId, ids) => readSamsaraSubjects(admin, orgId, { ...ids, driverSamsaraIds: [] }),
    openFromSignal: (orgId, policy, input) => openBreakdownAsPolicy(admin, orgId, policy, input),
    // R#4: the hauling truck, the pairing `gather.ts` reads too — never the GPS `assigned_vehicle_id`.
    readHaulingTrucks: async (orgId) => new Map((await readTrailersOnLoads(admin, orgId)).map((t) => [t.trailerId, t.vehicleId])),
  };
}

/**
 * RW-R1t: the tire detector's readers (D-RW42) — the samsara module's two exported tire readers and the tire
 * playbook's `readTruckTireJobs`; no tire table is named in lane R. `readTireSignals` returns open episodes and those
 * ended since `sinceIso`; passing `now` keeps it to the open ones (`tireHandoff` skips ended episodes either way).
 */
export function repairsTireReaders(admin: SupabaseClient, store: Pick<OpsStore, "readSwitches">, env: Env): TireDetectorDeps {
  const base = repairsDetectorReaders(admin, store, env);
  return {
    readRecentRepair: base.readRecentRepair,
    linkRepeat: base.linkRepeat,
    readSwitches: base.readSwitches,
    roadrepairOn: base.roadrepairOn,
    openFromSignal: base.openFromSignal,
    readHaulingTrucks: base.readHaulingTrucks,
    readOpenEpisodes: async (orgId, now) => (await readTireSignals(admin, orgId, TIRE_HANDOFF_EPISODE_KINDS, now.toISOString())).episodes,
    readTireJobs: (orgId, vehicleIds, fromIso, toIso) => readTruckTireJobs(admin, orgId, vehicleIds, fromIso, toIso),
    readTrailerStandings: async (orgId, now) => (await readTrailerAirStandings(admin, orgId, now)).standings,
  };
}

/**
 * RW-R3: the `repairs` runtime on the real readers — the case through roadrepair's `readBreakdown`, the research through
 * RW-R2's gather. `withWorker` hands the worker to the runner; it stays false until the labelled replay's recordings
 * exist (D-RW13), so the line MAIN adds to `opsRegistry.ts` is `repairsRuntimeFor(admin, env)`.
 */
export function repairsRuntimeFor(admin: SupabaseClient, env: Env, withWorker = false) {
  const research = repairsGatherReaders(admin, env);
  const readCase = (orgId: string, id: string) => readBreakdown(admin, orgId, id);
  const worker = withWorker ? repairsWorker((orgId, id, now) => gatherRepairsFacts(research, orgId, id, now), readCase) : undefined;
  const readCompleted = (orgId: string, ids: readonly string[]) => readCompletedOrdersForCases(admin, orgId, ids);
  return repairsRuntime(readCase, (orgId, unit) => readUnitSamsaraId(admin, orgId, unit), worker, readCompleted);
}

/**
 * RW-R3: the run starter for one org, for the five-minute pass. Nothing while the `roadrepair` module is off (D-RW18)
 * — the same gate the detectors ask — and `startSourceRuns` starts nothing while the playbook is off for the org.
 */
export async function startRepairsRunsForOrg(admin: SupabaseClient, store: OpsStore, orgId: string): Promise<{ started: number }> {
  if (!(await orgModuleSet(admin, orgId, ["roadrepair"])).has("roadrepair")) return { started: 0 };
  const cases = await listBreakdowns(admin, orgId, { state: "open" });
  // RW-R5 slice 1: which cases at a shop have a completed order — the source of their closing run.
  const atShop = cases.filter((c) => REPAIRS_AT_SHOP.includes(c.status)).map((c) => c.id);
  const started = (await startRepairsRuns(store, orgId, cases, await readCompletedOrdersForCases(admin, orgId, atShop))).started;
  // RW-R5 slice 2 (D-RW85): the driver's check-back a day after a repaired close — behind the same module gate.
  return { started: started + (await startRepairsCheckbackRunsForOrg(admin, store, orgId, new Date())).started };
}
