// The idling playbook's detector (ORC-P1): one run per IDLE-TEXTS episode. Called from IDLE-TEXTS' minute with
// the episodes still open after `stepEpisodes`, so it sees exactly the stops IDLE-TEXTS judges, and never more.
//
// ── ONE RUN PER STOP, NOT ONE PER MINUTE ────────────────────────────────────────────────────────────
// 0691's `ops_start_run` joins an OPEN run for the truck; an ENDED run is this detector's to judge. A stop whose
// run held on the gate's final hold (`stopped`), on a limit, or used its attempts (a person's turn, D-IT12) is not
// started again — that would re-judge from cycle 1 a stop the playbook has finished with. A run that ended on the
// DATA (stale or missing facts, a read that threw), was cancelled by a switch, or RESOLVED while the stop is open
// again (IDLE-TEXTS resumed it: same idle instant, same place, `resumesEndedEpisode`) is started again, up to
// IDLING_MAX_RUNS_PER_STOP, so one flaky minute does not end the watch over an hour-long stop.
import { isTerminalRunState, orgPlaybookMode, idlingPlaybook } from "@silvicom/shared";
import type { OpsSourceRun, OpsStore } from "../../../modules/ops/index.js";
import { IDLING_SOURCE_KIND } from "./runtime.js";

export const IDLING_MAX_RUNS_PER_STOP = 5;

/** The engine's settle reasons that mean "ended on the data, not on a decision" (runner.ts). */
const DATA_REASON = /^(stale_fact|missing_fact)\b/;

export interface LiveStop {
  episodeId: string;
  vehicleId: string;
  idleSince: string;
}

const restartable = (r: OpsSourceRun) =>
  r.state === "cancelled" || r.state === "failed" || r.state === "resolved" || (r.state === "held" && r.reason !== null && DATA_REASON.test(r.reason));

export async function startIdlingRuns(store: OpsStore, orgId: string, live: readonly LiveStop[]): Promise<{ started: number }> {
  if (live.length === 0) return { started: 0 };
  // Off for this org (its row, the org cap row, or the platform switch): start nothing, so an off playbook
  // does not open a run per stop each minute only for the runner to cancel it.
  const sw = await store.readSwitches(orgId, idlingPlaybook.key);
  if (sw.globalDisabled || orgPlaybookMode(sw.playbookMode, sw.orgCap) === "off") return { started: 0 };

  const since = new Date(Math.min(...live.map((s) => Date.parse(s.idleSince)))).toISOString();
  const prior = await store.runsForSources(orgId, idlingPlaybook.key, IDLING_SOURCE_KIND, live.map((s) => s.episodeId), since);
  let started = 0;
  for (const stop of live) {
    const runs = prior.filter((r) => r.sourceId === stop.episodeId);
    if (runs.some((r) => !isTerminalRunState(r.state))) continue;
    if (runs.some((r) => !restartable(r)) || runs.length >= IDLING_MAX_RUNS_PER_STOP) continue;
    const r = await store.startRun({
      orgId,
      playbookKey: idlingPlaybook.key,
      version: idlingPlaybook.version,
      subjectKind: "vehicle",
      subjectId: stop.vehicleId,
      vehicleId: stop.vehicleId,
      sourceKind: IDLING_SOURCE_KIND,
      sourceId: stop.episodeId,
    });
    if (r.created) started += 1;
  }
  return { started };
}
