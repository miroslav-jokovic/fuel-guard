// The idling playbook's detector (ORC-P1): one run per IDLE-TEXTS episode. Called from IDLE-TEXTS' minute with
// the episodes still open after `stepEpisodes`, so it sees exactly the stops IDLE-TEXTS judges, and never more.
// When a stop's run is started again, and when not, is `startSourceRuns`'s rule (../sourceRuns.ts), shared with the
// tire playbooks since ORC-T1.
import { idlingPlaybook } from "@silvicom/shared";
import type { OpsStore } from "../../../modules/ops/index.js";
import { startSourceRuns } from "../sourceRuns.js";
import { IDLING_SOURCE_KIND } from "./runtime.js";

export const IDLING_MAX_RUNS_PER_STOP = 5;

export interface LiveStop {
  episodeId: string;
  vehicleId: string;
  idleSince: string;
}

export async function startIdlingRuns(store: OpsStore, orgId: string, live: readonly LiveStop[]): Promise<{ started: number }> {
  return startSourceRuns(
    store,
    orgId,
    idlingPlaybook,
    IDLING_SOURCE_KIND,
    IDLING_MAX_RUNS_PER_STOP,
    live.map((s) => ({ sourceId: s.episodeId, subjectKind: "vehicle", subjectId: s.vehicleId, vehicleId: s.vehicleId, since: s.idleSince })),
  );
}
