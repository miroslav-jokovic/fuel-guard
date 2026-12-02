/**
 * fuel-spend — the first module of the 2026-08-26 re-founding (D-ARC1, docs/ARCHITECTURE.md §4).
 *
 * The harness over what fuel actually cost: vendor statements in, the daily rollup, the
 * reconciliation runs, the exception lifecycle, and the rendered spend report. Owns
 * `fuel_statements`, `fuel_statement_lines`, `fuel_spend_days`, `fuel_recon_runs`,
 * `fuel_exceptions`, `fuel_exception_events` — and per D-ARC3 nothing outside this directory
 * writes them (`scripts/table-writers.json` is the enforcement).
 *
 * This file is the module's ONLY public surface. An import that reaches past it into a sibling
 * module's internals fails `lint:boundaries`; an import from here into `../../services/*` is
 * tolerated while the un-carved remainder still lives there, and each such import is a TODO the
 * next carve-out inherits (none left — fuelIdleVerdict resolved into idle's interface, and
 * dqBinder/pdfDraw was PROMOTED to lib/pdfDraw as the shared PDF toolkit, both 2026-08-26).
 */
export { registerSpendRoutes } from "./routes/spend.js";
export { registerReportRoutes } from "./routes/report.js";
export { registerExceptionRoutes } from "./routes/exceptions.js";
export { registerOpportunityRoutes } from "./routes/opportunities.js";
export { registerStatementRoutes } from "./routes/statements.js";
export { startFuelSpendRollupScheduler } from "./fuelSpendRollupScheduler.js";
export { startPilotBillMailScheduler } from "./pilotBillMailScheduler.js";
export { readPilotBillMails, type PilotBillMail } from "./pilotBillMail.js";
export { runFuelReconciliation } from "./fuelReconRun.js";
export { getFleetMpg, getFleetMpgSeries, type FleetMpgResult, type FleetMpgSeries } from "./fleetMpg.js";
export { assistantFuelReport, fuelReportCapability, MAX_REPORT_UNITS, REPORT_PERIODS } from "./assistantFuelReport.js";
export { FUEL_FILLS_DATASET, readFuelFills } from "./assistantFillsDataset.js";
export { getMileageAgreement, type MileageAgreementResult } from "./mileageAgreement.js";
export { ingestFuelStatement, STATEMENT_BUCKET } from "./fuelStatementIngest.js";
// Fuel problems' summary tiles (`GET /fueling/findings/summary`), per role: the operations briefing reads the
// figure the page shows rather than counting the ledger again (ORC-R1, D-AIN4).
export { readFindingsSummary, type FindingsSummary } from "./findingsRead.js";
