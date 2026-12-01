import type { AssistantToolName } from "@silvicom/shared";
import type { AssistantCapability } from "../../lib/assistantCapability.js";
import { cardHoldsCapability } from "../efs/index.js";
import { driverFilesCapability } from "../evidence/index.js";
import { financeReportCapability, incomeStatementCapability } from "../financial/index.js";
import { maintenanceCostCapability } from "../fleetpal/index.js";
import { fuelReportCapability } from "../fuel-spend/index.js";
import { idleReportCapability } from "../idle/index.js";
import { iftaReportCapability } from "../ifta/index.js";
import { fleetNowCapability } from "../livemap/index.js";
import { loadsByTruckCapability } from "../loads/index.js";
import { annualDueCapability } from "../maintenance/index.js";
import { recruitingCapability } from "../recruiting/index.js";
import { fleetOverviewCapability } from "./assistantFleetOverview.js";
import { queryDataCapability } from "./assistantQueryData.js";

/**
 * The capabilities the assistant composes (AIN-1, D-AIN3). Each is declared by its module, beside the
 * page read it calls (D-AI2); this file only collects them, so `insights` owns no other module's words,
 * schema or read. Every one is a PAGE's figure (`ASSISTANT_TOOL_PAGE` names its page, D-AIN4) except
 * `query_data` (D-AIN13), the general data tool, whose datasets are each owned by their module — pinned by
 * "every capability's figure is a page's, except the general data tool".
 *
 * The tools NOT here are `LEGACY_TOOLS` in `askTools.ts`: the 13 that sum raw tables themselves, and
 * migrate onto a page's read or retire at AIN-2. That list may only shrink.
 */
export const ASSISTANT_CAPABILITIES: readonly AssistantCapability[] = [
  fuelReportCapability,
  iftaReportCapability,
  cardHoldsCapability,
  idleReportCapability,
  fleetNowCapability,
  loadsByTruckCapability,
  driverFilesCapability,
  annualDueCapability,
  recruitingCapability,
  maintenanceCostCapability,
  financeReportCapability,
  incomeStatementCapability,
  fleetOverviewCapability,
  // D-AIN13: the general data tool — the one capability with no page (`ASSISTANT_PAGELESS_CAPABILITIES`).
  queryDataCapability,
] as readonly AssistantCapability[];

const BY_NAME = new Map<string, AssistantCapability>(ASSISTANT_CAPABILITIES.map((c) => [c.name, c]));

/** The capability behind a tool name, or undefined for a legacy tool (and for `open_view`). */
export function assistantCapabilityFor(name: AssistantToolName | string): AssistantCapability | undefined {
  return BY_NAME.get(name);
}
