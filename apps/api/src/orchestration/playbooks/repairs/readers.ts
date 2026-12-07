// The repairs detector's readers, from the modules that own each table (RW-R1b): the warnings are the Samsara
// collector's (`listActiveWarnings`), the units the roster's (`readSamsaraSubjects`), the module switch the
// entitlement gate's (`orgModuleSet`, the same cached `org_module_enabled` read every route makes), and the
// switches the ops engine's. Only the door is not here: it is lane S's roadrepair export, handed in by whoever
// wires the detector (BLOCKED-ON in the RW-R1b log).
import type { SupabaseClient } from "@supabase/supabase-js";
import { REPAIRS_PLAYBOOK_KEY } from "@silvicom/shared";
import { orgModuleSet } from "../../../middleware/requireModule.js";
import type { OpsStore } from "../../../modules/ops/index.js";
import { readSamsaraSubjects } from "../../../modules/roster/index.js";
import { listActiveWarnings } from "../../../modules/samsara/index.js";
import type { RepairsDetectorDeps } from "./detector.js";

export function repairsDetectorReaders(admin: SupabaseClient, store: Pick<OpsStore, "readSwitches">): Omit<RepairsDetectorDeps, "openFromSignal"> {
  return {
    readSwitches: (orgId) => store.readSwitches(orgId, REPAIRS_PLAYBOOK_KEY),
    roadrepairOn: async (orgId) => (await orgModuleSet(admin, orgId, ["roadrepair"])).has("roadrepair"),
    listActiveWarnings: (orgId, kinds) => listActiveWarnings(admin, orgId, kinds),
    readUnits: (orgId, ids) => readSamsaraSubjects(admin, orgId, { ...ids, driverSamsaraIds: [] }),
  };
}
