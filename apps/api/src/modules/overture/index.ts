/**
 * overture — the Overture Maps collector (RW-S1a = REPAIR-SEARCH-PLAN RS4, D-IRS10; docs/ARCHITECTURE.md §2).
 * Owns the global `overture_releases`, `overture_places` and `overture_localities` (0739). Its source is the monthly
 * extract `.github/workflows/overture-places.yml` publishes on this public repository; it imports no other module.
 */
export { startOvertureScheduler } from "./scheduler.js";
export { runOvertureLoad, type OvertureLoadResult } from "./load.js";
export { releaseDate } from "./releases.js";
// RW-S1b (RS6): the serving release's places near a point, for the repair search (wired in orchestration).
export { readCurrentOvertureRelease, readOverturePlacesNear, type OvertureRelease } from "./placeReads.js";
