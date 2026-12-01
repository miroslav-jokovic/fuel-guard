import type Anthropic from "@anthropic-ai/sdk";
import { ASSISTANT_TOOL_NAMES, type AssistantDataset, type AssistantToolName, type AssistantView } from "@silvicom/shared";
import { capabilityTool } from "../../lib/assistantCapability.js";
import { ASSISTANT_CAPABILITIES } from "./assistantCapabilities.js";
import { queryDataCapabilityFor, type HeldPermissions } from "./assistantQueryData.js";
import { openViewTool } from "./openAssistantView.js";
import { findDocumentsTool } from "../evidence/index.js";

/**
 * The assistant's tool DEFINITIONS — what the model is shown.
 *
 * Since AIN-1 (D-AIN3) there are two kinds, and only one may grow:
 *   · CAPABILITIES — declared by their own module beside the page read they call, schema derived from
 *     Zod (`assistantCapabilities.ts`, `lib/assistantCapability.ts`). Every new tool is one of these.
 *   · `LEGACY_TOOLS` — the 9 written here by hand, whose implementations in `askData.ts` sum raw
 *     tables themselves, so their figure is no page's (`ASSISTANT_TOOL_PAGE` null). AIN-2 moves each onto
 *     a page's read or retires it; the list may only shrink (pinned by "the legacy list only shrinks").
 */
// ── Safe, org-scoped query tools. The AI can ONLY call these (never raw SQL), and every query is
// pinned to the caller's org on the server — so it can't reach another tenant's data. ─────────────────

export const LEGACY_TOOLS: Anthropic.Tool[] = [
  // ── Theft / alerts ──
  {
    name: "odometer_accuracy",
    description: "How accurately drivers (or vehicles) entered odometers vs. the Samsara reading: fills, mismatches (>5 mi), accuracy %, avg/max deviation. Worst first.",
    input_schema: {
      type: "object",
      properties: { by: { type: "string", enum: ["driver", "vehicle"] }, period_days: { type: "integer" }, limit: { type: "integer" } },
      required: ["by"],
    },
  },
  {
    name: "count_signal",
    description: "How many open theft cases in the period contain a given signal. Signals: location_mismatch, tank_space_exceeded, exceeds_tank_capacity, tank_fill_short, cumulative_overfuel, odometer_mismatch, card_multi_vehicle, rapid_repeat_fueling, off_hours_fueling.",
    input_schema: { type: "object", properties: { signal: { type: "string" }, period_days: { type: "integer" } }, required: ["signal"] },
  },
  // ── Fuel economics ──
  {
    name: "fuel_ranking",
    description: "Rank drivers, vehicles, or fuel stations by a fuel metric over the period. metric=spend|gallons|mpg. order=desc (highest first, default) or asc (lowest first — e.g. worst MPG). An MPG here is that subject's own figure over its own fills, which is NOT the fleet MPG and must not be compared with it.",
    input_schema: {
      type: "object",
      properties: {
        by: { type: "string", enum: ["driver", "vehicle", "station"] },
        metric: { type: "string", enum: ["spend", "gallons", "mpg"] },
        order: { type: "string", enum: ["desc", "asc"] },
        period_days: { type: "integer" },
        limit: { type: "integer" },
      },
      required: ["by", "metric"],
    },
  },
  // ── Drivers ──
  {
    name: "driver_performance",
    description: "Driver performance scores over the period, averaged per driver and ranked. metric=safety|efficiency. order=desc (best first, default) or asc (worst first).",
    input_schema: {
      type: "object",
      properties: { metric: { type: "string", enum: ["safety", "efficiency"] }, order: { type: "string", enum: ["desc", "asc"] }, period_days: { type: "integer" }, limit: { type: "integer" } },
    },
  },
  // ── Integrity, coverage & fleet ──
  {
    name: "fleet_roster",
    description: "Fleet size right now: total and active counts of vehicles, drivers, and trailers.",
    input_schema: { type: "object", properties: {} },
  },
];

/** Every static definition the model can be shown: the legacy tools and the derived capabilities. */
// `find_documents` runs with the CALLER (each paper is checked as the download route checks it), which a
// capability's (admin, orgId, input) cannot carry — so it is declared beside the read and run by `askData`.
export const TOOLS: Anthropic.Tool[] = [...LEGACY_TOOLS, ...ASSISTANT_CAPABILITIES.map(capabilityTool), findDocumentsTool];

/**
 * The definitions this caller's model request carries (F21 R5, D-AI1): exactly `allowed`, in the
 * contract's order so one role's tool block — the start of the cached prefix — is byte-identical from
 * one question to the next. A name in the contract with no definition here, or the reverse, is a test
 * failure (`askTools.test.ts`), so the two lists cannot drift.
 */
export function toolsFor(
  allowed: readonly AssistantToolName[],
  views: readonly AssistantView[] = [],
  datasets: readonly AssistantDataset[] = [],
  /** Q-AIN12 (b): the caller's named permissions, which cut each dataset's permission-gated fields. */
  held: HeldPermissions = {},
): Anthropic.Tool[] {
  // `open_view`'s definition lists the caller's own pages (F21 Step 5) and `query_data`'s their own
  // datasets (D-AIN13, per dataset since 2026-12-01), so both are built per caller; with nothing to
  // offer, each is left out whatever `allowed` says. Stable per role, as the cache needs.
  const byName = new Map(TOOLS.filter((t) => t.name !== "query_data").map((t) => [t.name, t]));
  if (views.length) byName.set("open_view", openViewTool(views));
  if (datasets.length) byName.set("query_data", capabilityTool(queryDataCapabilityFor(datasets, held)));
  return ASSISTANT_TOOL_NAMES.filter((n) => allowed.includes(n)).map((n) => byName.get(n)!).filter(Boolean);
}
