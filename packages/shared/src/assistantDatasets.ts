import type { SectionClaim } from "./auth.js";
import type { UserRole } from "./constants.js";
import type { ModuleKey, ModuleSet } from "./entitlements.js";
import { canReachSurface } from "./surfaces.js";
import { SURFACES } from "./surfaceCatalogue.js";

/**
 * Who may query which `query_data` dataset (D-AIN13, owner ruling 2026-11-30; per-dataset gate 2026-12-01).
 *
 * ── WHY PER DATASET, AND WHY BY PAGE ─────────────────────────────────────────────────────────────
 * The first dataset (fuel fills) sat behind the `fuel` view, so the tool's one entry in
 * `ASSISTANT_TOOL_ACCESS` could be that gate. The loads are a dispatch page's rows, and a dispatcher who
 * may not open Fuel costs must still be able to ask about loads — while a safety manager who may not open
 * Loads must never count them through the assistant. One gate for the tool cannot say both, so each
 * dataset names the PAGE its rows are read for, and the caller is offered exactly the datasets whose page
 * the sidebar would offer them (`canReachSurface`, the check `open_view` asks per page). No section or
 * role is written here: the page's gate in `surfaceCatalogue.ts` is the one source, so a matrix change
 * moves the assistant with the page — deriving, not restating (CLAUDE.md "No workarounds").
 *
 * The keys are the API's dataset keys (`insights/assistantQueryData.ts` `DATASETS`); a key here without a
 * reader there, or the reverse, fails "every dataset has a gate and a reader".
 */
export const ASSISTANT_DATASETS = {
  // Fuel costs reads `fuel_spend_lines`, the same rows (`fuel-spend/assistantFillsDataset.ts`).
  fuel_fills: { surfaceKey: "fuel.spend" },
  // The Loads page's Delivered tab (`loads/assistantLoadsDataset.ts`): `dispatch` bought, `dispatch` view.
  loads: { surfaceKey: "dispatch.loads" },
  // The Idling page's rollup days (`idle/assistantIdleDataset.ts`): `safety` view, as `/api/idle/*` asks.
  idle_days: { surfaceKey: "safety.idling" },
  // The Roadside inspections page's list (`inspections/read/assistantInspectionsDataset.ts`): `safety` view.
  inspections: { surfaceKey: "safety.roadside-inspections" },
  // The Drivers page's file columns (`evidence/assistantDriverFilesDataset.ts`): `roster` view.
  driver_files: { surfaceKey: "fleet.drivers" },
  // The Fuel alerts page (`anomalies/assistantAlertsDataset.ts`): `safety` view, its rules `fuelAlertsList.ts`.
  alerts: { surfaceKey: "safety.alerts" },
  // The Vehicles page's columns (`roster/assistantTrucksDataset.ts`): `equipment` view (D-AIN14).
  trucks: { surfaceKey: "fleet.vehicles" },
} as const satisfies Record<string, { surfaceKey: string }>;

export type AssistantDataset = keyof typeof ASSISTANT_DATASETS;
export const ASSISTANT_DATASET_NAMES = Object.keys(ASSISTANT_DATASETS) as AssistantDataset[];

const surfaceOf = (d: AssistantDataset) => SURFACES.find((s) => s.key === ASSISTANT_DATASETS[d].surfaceKey);

/** The modules any dataset's page needs, so the API resolves them before asking `assistantDatasetsFor`. */
export const ASSISTANT_DATASET_MODULES: readonly ModuleKey[] = [
  ...new Set(ASSISTANT_DATASET_NAMES.flatMap((d) => (surfaceOf(d)?.module ? [surfaceOf(d)!.module as ModuleKey] : []))),
];

/**
 * The datasets this caller may query: each one's page gate, in `ASSISTANT_DATASETS` order (stable, so the
 * per-caller tool definition — part of the cached prompt prefix — is stable per role).
 */
export function assistantDatasetsFor(
  role: UserRole | null | undefined,
  claim: SectionClaim | null | undefined,
  modules: ModuleSet | null,
): AssistantDataset[] {
  if (!role || role === "driver") return [];
  return ASSISTANT_DATASET_NAMES.filter((d) => {
    const s = surfaceOf(d);
    return !!s && canReachSurface(s, role, modules, claim ?? null);
  });
}
