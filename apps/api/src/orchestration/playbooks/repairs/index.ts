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
