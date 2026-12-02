import type { Verdict } from "@hazmat/engine";

/**
 * The Placard Calculator's form model moved to `packages/shared/src/hazmatCalcForm.ts` (LOAD-WIZARD-PLAN W6,
 * 2026-12-02), so the driver-stop placard proposal builds its engine request through the same functions. This
 * file re-exports it under the old path for the calculator's components, and keeps the one type that names the
 * engine's `Verdict`, which `packages/shared` does not depend on.
 */
export {
  EQUIPMENT_OPTIONS,
  equipmentSpec,
  equipmentFromTrailerType,
  TANK_STATE_OPTIONS,
  QUANTITY_UNIT_OPTIONS,
  GROSS_WEIGHT_UNIT_OPTIONS,
  OTHER_FREIGHT_OPTIONS,
  marinePollutantPerPackage,
  MARINE_PER_PACKAGE_UNIT_OPTIONS,
  marinePollutantThresholdPct,
  VESSEL_LEG_OPTIONS,
  CAPACITY_UNIT_OPTIONS,
  emptyLine,
  emptyForm,
  calcFormReady,
  parseBusinessDayIds,
  hasResolvedLine,
  linePackagingDerivation,
  linePackagingKind,
  lineGrossWeightLb,
  buildEngineLine,
  buildEngineLines,
  buildCalcRequest,
  suggestedGrossLb,
  stripCitations,
  PACKAGE_TYPE_OPTIONS,
  type QuantityUnit,
  type VehicleKind,
  type TankState,
  type CalcLineForm,
  type CalcForm,
  type EquipmentSpec,
  type DeclaredLineProvenance,
} from "@silvicom/shared";

export interface CalcResult {
  engineVersion: string;
  datasetVersion: string;
  datasetProvisional: boolean;
  verdict: Verdict;
}
