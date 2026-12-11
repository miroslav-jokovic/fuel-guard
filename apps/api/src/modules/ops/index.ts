/**
 * ops — the orchestrator's engine (OPERATIONS-ORCHESTRATOR-PLAN D-ORC3, docs/ARCHITECTURE.md §1 layer 4,
 * §4 the `ops` row). Owns every `ops_*` table (0691, 0700); nothing else names them.
 *
 * ORC-K3: the runner. Playbooks (lane P, `orchestration/playbooks/`) and capability executors (each
 * collector's `actions/`, lane M) are handed to `startOpsRunner` by `orchestration/opsRegistry.ts` — this
 * module imports neither, so the dependency direction stays downward (D-ORC1).
 *
 * ORC-K4a: the readers the rest of the API asks instead of naming an `ops_*` table — a case's run for its
 * colour (D-ORC9), a run's history for the desk, and the owner's escalation minutes (D-ORC22).
 */
export { startOpsRunner, opsTick, type OpsRunnerInputs, type OpsTickMetricLine, OPS_RUNNER_INTERVAL_MS, OPS_LEASE_SECONDS, OPS_PARTITIONS_EVERY_MS } from "./scheduler.js";
export { runOne, factsHash, type OpsRunnerDeps, type OpsRunVerdict } from "./runner.js";
export type { PlaybookRuntime, AnyPlaybookRuntime, OpsWorkerRuntime, OpsWorkerActionTool, OpsPlannedAction, OpsFactsRead, OpsActionExecutor, OpsExecuteCall, OpsShadowAnswer, OpsExecution, OpsSuppression, OpsSuppressionReader, OpsPositionReader, OpsDeferralOf, OpsSourceHealthReader } from "./runtime.js";
// ORC-K6 (D-ORC38): lane M's driver-send outcome in the runner's words, for lane P's executor seam.
export { opsExecutionOfDriverSend } from "./runtime.js";
export { supabaseOpsStore, type OpsStore, type OpsRunRow, type OpsSourceRun, type OpsActRecord, type OpsSwitches } from "./store.js";
export { readRunsForCases, readRunTimeline, readPlaybookEscalation, readLatestRunsBySubject, type OpsCaseRun, type OpsLatestRun } from "./readers.js";
// RW-B4 (lane B): a run's own completed actions through one capability — how `repair_bills` settles its ledger.
export { readRunSucceededActions, type RunSucceededAction } from "./storeReads.js";
export { opsRouter, type OpsRouterDeps } from "./routes.js"; // ORC-K4b: settings, promotion and confirmation (/api/ops)
// ORC-R2 (lane R asked, D-ORC28): the Operations page's per-playbook figures — mode, lists, today, confirmations, breaker.
// ORC-R5 (lane R asked): D-ORC58's weekly figures per worker, for the briefing email and the Automations rows.
export { readWorkerWeeks, OPS_REOPEN_WINDOW_MS, type OpsWorkerWeek } from "./weekReads.js";
export { readShadowCount, readShadowDays, type ShadowCount, type ShadowWrongFacts } from "./shadowDays.js"; // ORC-I2 (lane R asked): D-ORC59 (2)'s Shadow days, from the records
