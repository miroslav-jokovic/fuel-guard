// One run per signal (ORC-P1's rule, idling/detector.ts), for every playbook whose detector hands the engine a list of
// live signals: idling's open stops, the tires' open episodes, the trailers' lit lamps. Moved here from idling's
// detector when the tire playbooks became the second and third users (ORC-T1), so the rule exists once.
//
// ── ONE RUN PER SIGNAL, NOT ONE PER TICK ──────────────────────────────────────────────────────────────
// 0691's `ops_start_run` joins an OPEN run for the subject; an ENDED run is this function's to judge. A signal whose
// run held on the gate's final hold (`stopped`), on a limit, or used its attempts (a person's turn) is not started
// again — that would re-judge from cycle 1 a signal the playbook has finished with. A run that ended on the DATA
// (stale or missing facts, a read that threw), was cancelled by a switch, or RESOLVED while the signal is live again
// is started again, up to `maxRunsPerSource`, so one flaky tick does not end the watch over a long signal.
//
// ── A NEW READING RE-ARMS THE DATA HOLDS (ORC-T1 audit T1#4, MAIN ruling 2026-12-09 WHITE Q6) ──────────────────────────────
// A signal that names `freshAt` (when its own data last moved) does not count a run that held on the data
// (`stale_fact` / `missing_fact`) before that moment against the bound: that run judged a picture the signal has since
// replaced. Measured on production 2026-12-08: the only open truck flat stopped reporting, and its five runs all held
// `stale_fact: reading` within 2 h 17 min, so if the truck had reported again with the tire still flat no run would
// have started and the driver would never be told. A signal without `freshAt` (idling's stops) keeps the plain bound.
//
// ── SHADOW DOES NOT USE UP A SOURCE (D-RW62, MAIN audit ruling 2026-12-09; found by W#2, B#1) ─────────────────────
// In Shadow a run cannot move its subject, so it records `would_act` each cycle until its attempts are used up and
// ends `held attempts_exhausted` — a person's turn by the rule above. But no person was ever asked and nothing was
// done: switching the worker on would then carry nothing that Shadow had already seen (an approved order, a
// received bill). So once the org's mode is above watch, a run that ended that way having only ever recorded
// `would_act` (the store's `shadowExhausted`) is restartable. In Shadow it stays ended, so Shadow judges each
// signal once; the restart still counts against `maxRunsPerSource`.
import { isTerminalRunState, OPS_MODE_RANK, orgPlaybookMode } from "@silvicom/shared";
import type { OpsSourceRun, OpsStore } from "../../modules/ops/index.js";

/** The engine's settle reasons that mean "ended on the data, not on a decision" (runner.ts). */
const DATA_REASON = /^(stale_fact|missing_fact)\b/;

export interface LiveSource {
  sourceId: string;
  subjectKind: string;
  subjectId: string;
  vehicleId: string | null;
  /** When the signal began: prior runs are read from here. */
  since: string;
  /** When the signal's own data last moved (an episode's newest reading). Data holds before it do not count. */
  freshAt?: string;
}

const heldOnData = (r: OpsSourceRun) => r.state === "held" && r.reason !== null && DATA_REASON.test(r.reason);
const restartable = (r: OpsSourceRun, aboveWatch: boolean) =>
  r.state === "cancelled" || r.state === "failed" || r.state === "resolved" || heldOnData(r) || (aboveWatch && r.shadowExhausted);
/** The runs the bound counts: all of them, less the data holds that judged data the signal has replaced since. */
const counted = (runs: readonly OpsSourceRun[], freshAt: string | undefined) =>
  freshAt === undefined ? runs.length : runs.filter((r) => !(heldOnData(r) && Date.parse(r.createdAt) < Date.parse(freshAt))).length;

export async function startSourceRuns(
  store: OpsStore,
  orgId: string,
  playbook: { key: string; version: number },
  sourceKind: string,
  maxRunsPerSource: number,
  live: readonly LiveSource[],
): Promise<{ started: number }> {
  if (live.length === 0) return { started: 0 };
  // Off for this org (its row, the org cap row, or the platform switch): start nothing, so an off playbook does not
  // open a run per signal each tick only for the runner to cancel it.
  const sw = await store.readSwitches(orgId, playbook.key);
  const mode = orgPlaybookMode(sw.playbookMode, sw.orgCap);
  if (sw.globalDisabled || mode === "off") return { started: 0 };
  const aboveWatch = OPS_MODE_RANK[mode] > OPS_MODE_RANK.watch;

  const since = new Date(Math.min(...live.map((s) => Date.parse(s.since)))).toISOString();
  const prior = await store.runsForSources(orgId, playbook.key, sourceKind, live.map((s) => s.sourceId), since);
  let started = 0;
  for (const s of live) {
    const runs = prior.filter((r) => r.sourceId === s.sourceId);
    if (runs.some((r) => !isTerminalRunState(r.state))) continue;
    if (runs.some((r) => !restartable(r, aboveWatch)) || counted(runs, s.freshAt) >= maxRunsPerSource) continue;
    const r = await store.startRun({
      orgId,
      playbookKey: playbook.key,
      version: playbook.version,
      subjectKind: s.subjectKind,
      subjectId: s.subjectId,
      vehicleId: s.vehicleId,
      sourceKind,
      sourceId: s.sourceId,
    });
    if (r.created) started += 1;
  }
  return { started };
}
