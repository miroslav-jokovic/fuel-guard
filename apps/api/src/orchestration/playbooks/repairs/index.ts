// The road worker (REPAIR-WORKER-PLAN lane R). RW-R1b: the detectors that open or update a unit's breakdown case.
export {
  detectRepairSignals,
  modeOfUnit,
  type BreakdownSignalInput,
  type BreakdownSignalRefusal,
  type BreakdownSignalResult,
  type RepairsDetectorDeps,
  type RepairsDetectorResult,
} from "./detector.js";
export { repairsDetectorReaders, repairsTireReaders } from "./readers.js";
// RW-R1t: the tire hand-off detector (D-RW42, D-RW44).
export { detectTireHandoffs, readTireHandoffs, TIRE_HANDOFF_EPISODE_KINDS, type TireDetectorDeps, type TireDetectorResult } from "./tireDetector.js";
// RW-R2: the research gather behind the worker's read tools (`REPAIRS_READ_TOOLS`, shared), read by RW-R3's turn.
export { gatherRepairsFacts, repairsGatherReaders, type RepairsGatherDeps } from "./gather.js";
// RW-R3: the `repairs` playbook runtime, its worker and its run starter (unwired: the lines are in the PR body for MAIN).
export { liveRepairCases, repairsCaseFactsOf, repairsHandOff, repairsHandOffTool, repairsNotifyTool, repairsRuntime, repairsWorker, startRepairsRuns, REPAIRS_SOURCE_KIND, REPAIRS_SUBJECT_KIND } from "./runtime.js";
export { repairsRuntimeFor, startRepairsRunsForOrg } from "./readers.js";
// RW-R3b's read half for lane W's screen (MAIN's board orders-v 5): roadrepair's own reader and door, re-exported here
// so lane W has one place to take the road worker's proposals from.
export { approveBreakdownIssue, readProposedBreakdownIssues, type ProposedBreakdownIssue } from "../../../modules/roadrepair/index.js";
// RW-R3b: the worker's can_wait proposal — its action tool and the executor MAIN registers under `roadrepair.propose_issue`.
export { proposeBreakdownIssueExecutor, repairsProposeIssueTool, REPAIRS_PROPOSE_STEP } from "./proposeIssue.js";
// RW-R4: the worker's shop_now — its two action tools, and the executor MAIN registers under `roadrepair.choose_shop`.
export { chooseBreakdownShopExecutor, repairsChooseShopTool, repairsDraftWorkOrderTool, repairsSendDriverTool, REPAIRS_CHOOSE_SHOP_STEP, REPAIRS_DRAFT_STEP, REPAIRS_SEND_DRIVER_STEP, sendBreakdownDriverExecutor } from "./shopNow.js";
// Q12 (orders-v 17): the road worker's Shadow comparison for the briefing.
export { personOutcomeOf, readRepairsShadowComparison, repairsComparisonCounts } from "./shadowReport.js";
// RW-R5 slice 1: the code rule closes a case once its 360 order completed (0774).
export { closeBreakdownOnCompletionExecutor, repairsClosePlan, REPAIRS_CLOSE_ON_COMPLETION_STEP } from "./closeLoop.js";
