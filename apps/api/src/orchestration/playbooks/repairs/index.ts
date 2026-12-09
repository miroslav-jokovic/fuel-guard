// The road worker (REPAIR-WORKER-PLAN lane R). RW-R1b: the detectors that open or update a unit's breakdown case.
export {
  detectRepairSignals,
  type BreakdownSignalInput,
  type BreakdownSignalRefusal,
  type BreakdownSignalResult,
  type RepairsDetectorDeps,
  type RepairsDetectorResult,
} from "./detector.js";
export { repairsDetectorReaders } from "./readers.js";
