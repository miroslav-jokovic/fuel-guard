// The tire playbooks (ORC-P3 detector data, ORC-T1): their runtimes for the runner, their detector for the warning
// desk's five-minute pass.
export { tiresRuntime, trailerTiresRuntime, TIRES_SOURCE_KIND, TRAILER_TIRES_SOURCE_KIND } from "./runtime.js";
export { readTruckTireJobs, tiresWorldReader, trailerTiresWorldReader, type TiresWorld, type TrailerTiresWorld } from "./world.js";
export { startTireRuns, liveLamps, liveTireEpisodes, TIRES_MAX_RUNS_PER_SOURCE } from "./detector.js";
