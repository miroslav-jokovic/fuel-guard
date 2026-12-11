/**
 * The dispatch workers' shared code, one barrel per lane (board ruling Q8, 2026-12-11). Written once: each lane
 * exports its own files from its own `<folder>/index.ts`, which only that lane edits, so two lanes never edit one
 * line. The root `packages/shared/src/index.ts` carries exactly one line for this build, pointing here.
 */
export * from "./unit.js";
export * from "./externalLoadContract.js";
export * from "./research/index.js";
export * from "./rules/index.js";
export * from "./hours/index.js";
