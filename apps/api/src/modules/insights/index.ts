/**
 * insights — the cross-cutting read-only harness carved 2026-08-27 (program step P1.6,
 * docs/plans/architecture/SEPARATION-PROGRAM-PLAN.md; the matrix row landed with P0.1).
 * Report exports (CSV/PDF), detection-metrics surfaces, and the ask-the-data endpoint: readers
 * over many owners' tables, writers of none. Named debt, inherited knowingly: askData still
 * reads three raw-layer tables directly (pinned by path in check-table-access.mjs) and the
 * report queries read owners' tables raw — the owner-interface pass is the P6.1 burn-down.
 */
export { reportsRouter } from "./routes/reports.js";
export { aiRouter } from "./routes/ai.js";
/**
 * The fleet Dashboard in one call (queue item 5 step 3). It lives in `insights` for the reason the
 * module exists: a read-only harness over many owners' data, writing none of it — and it reaches the
 * two owners it cannot measure in SQL (`fuel`'s declined count, `idle`'s cost basis) through their
 * own indexes.
 */
export { dashboardRouter } from "./routes/dashboard.js";
export { readDashboardSummary } from "./dashboardSummary.js";
/**
 * The operations briefings (OPERATIONS-ORCHESTRATOR-PLAN ORC-R1, D-ORC25): the daily and weekly management
 * email, computed from the pages' own readers and written around by a model, and the page that lists them.
 * Still a writer of none of its own tables: what was sent lives in messaging's delivery ledger.
 */
export { briefingsRouter } from "./briefings/routes.js";
export { briefingSendingRouter } from "./briefings/sendingRoutes.js"; // the on/off switch per briefing (0727)
export { startBriefingScheduler } from "./briefings/scheduler.js";
export type { BriefingWorker } from "./briefings/figures.js"; // ORC-I2: the seam lane P's comparison reader plugs into
// The Operations page (ORC-R2, D-ORC28): every check's mode and day, the open cases' colours, the feeds the checks read.
