import type Anthropic from "@anthropic-ai/sdk";
import { ASSISTANT_TOOL_NAMES, type AssistantToolName, type AssistantView } from "@silvicom/shared";
import { capabilityTool } from "../../lib/assistantCapability.js";
import { ASSISTANT_CAPABILITIES } from "./assistantCapabilities.js";
import { openViewTool } from "./openAssistantView.js";

/**
 * The assistant's tool DEFINITIONS — what the model is shown.
 *
 * Since AIN-1 (D-AIN3) there are two kinds, and only one may grow:
 *   · CAPABILITIES — declared by their own module beside the page read they call, schema derived from
 *     Zod (`assistantCapabilities.ts`, `lib/assistantCapability.ts`). Every new tool is one of these.
 *   · `LEGACY_TOOLS` — the 13 written here by hand, whose implementations in `askData.ts` sum raw
 *     tables themselves, so their figure is no page's (`ASSISTANT_TOOL_PAGE` null). AIN-2 moves each onto
 *     a page's read or retires it; the list may only shrink (pinned by "the legacy list only shrinks").
 */
// ── Safe, org-scoped query tools. The AI can ONLY call these (never raw SQL), and every query is
// pinned to the caller's org on the server — so it can't reach another tenant's data. ─────────────────

export const LEGACY_TOOLS: Anthropic.Tool[] = [
  // ── Theft / alerts ──
  {
    name: "fleet_summary",
    description: "Totals for a recent period: fuel spend, gallons, high/critical theft alerts, siphoning events, and suspicious declined attempts.",
    input_schema: { type: "object", properties: { period_days: { type: "integer", description: "Look-back window in days (default 30)" } } },
  },
  {
    name: "top_risk",
    description: "The drivers or vehicles with the most flagged fills in the period, ranked highest-first.",
    input_schema: {
      type: "object",
      properties: { by: { type: "string", enum: ["driver", "vehicle"] }, period_days: { type: "integer" }, limit: { type: "integer", description: "Max rows (default 5)" } },
      required: ["by"],
    },
  },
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
    name: "fuel_economics",
    description: "Fuel economics for a period: number of fills, total gallons, total spend, average price per gallon, fleet MPG (measured odometer miles over the tractor fuel behind them, withheld with a reason when coverage is too thin), and reefer (trailer) fuel spend + gallons.",
    input_schema: { type: "object", properties: { period_days: { type: "integer" } } },
  },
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
  {
    name: "spend_trend",
    description: "Fuel spend and gallons bucketed over time (bucket=day or week) for the period — for trend questions like 'is spend going up?'. Fleet MPG is included only at bucket=week: a day's fuel purchases are not that day's consumption, so there is no honest daily MPG.",
    input_schema: { type: "object", properties: { bucket: { type: "string", enum: ["day", "week"] }, period_days: { type: "integer" } } },
  },
  // ── Drivers & idling ──
  {
    name: "driver_performance",
    description: "Driver performance scores over the period, averaged per driver and ranked. metric=safety|efficiency. order=desc (best first, default) or asc (worst first).",
    input_schema: {
      type: "object",
      properties: { metric: { type: "string", enum: ["safety", "efficiency"] }, order: { type: "string", enum: ["desc", "asc"] }, period_days: { type: "integer" }, limit: { type: "integer" } },
    },
  },
  {
    name: "idling_summary",
    description:
      "Raw idle event totals for the last N days: idle hours and the cost of every idle minute, optionally the worst " +
      "idlers by driver or vehicle (set `by`). For the Idling page's figures (avoidable idle, calendar periods, week " +
      "over week, compared with before) use idle_report.",
    input_schema: { type: "object", properties: { by: { type: "string", enum: ["driver", "vehicle"] }, period_days: { type: "integer" }, limit: { type: "integer" } } },
  },
  // ── Integrity, coverage & fleet ──
  {
    name: "declined_summary",
    description: "Declined card attempts in the period, total and broken down by suspicion level (e.g. alert/warn/none).",
    input_schema: { type: "object", properties: { period_days: { type: "integer" } } },
  },
  {
    name: "telematics_coverage",
    description: "What share of fills in the period are corroborated by Samsara telematics: total fills, corroborated fills, and coverage %.",
    input_schema: { type: "object", properties: { period_days: { type: "integer" } } },
  },
  {
    name: "import_activity",
    description: "Recent EFS/report imports in the period: source, kind, filename, status, and row counts (total/inserted/duplicate). Newest first.",
    input_schema: { type: "object", properties: { period_days: { type: "integer" }, limit: { type: "integer" } } },
  },
  {
    name: "fleet_roster",
    description: "Fleet size right now: total and active counts of vehicles, drivers, and trailers.",
    input_schema: { type: "object", properties: {} },
  },
];

/** Every static definition the model can be shown: the legacy tools and the derived capabilities. */
export const TOOLS: Anthropic.Tool[] = [...LEGACY_TOOLS, ...ASSISTANT_CAPABILITIES.map(capabilityTool)];

/**
 * The definitions this caller's model request carries (F21 R5, D-AI1): exactly `allowed`, in the
 * contract's order so one role's tool block — the start of the cached prefix — is byte-identical from
 * one question to the next. A name in the contract with no definition here, or the reverse, is a test
 * failure (`askTools.test.ts`), so the two lists cannot drift.
 */
export function toolsFor(allowed: readonly AssistantToolName[], views: readonly AssistantView[] = []): Anthropic.Tool[] {
  // `open_view`'s definition lists the caller's own pages (F21 Step 5), so it is built per caller; with
  // no page to offer it is left out, whatever `allowed` says. Stable per role, as the cache needs.
  const byName = new Map([...TOOLS, ...(views.length ? [openViewTool(views)] : [])].map((t) => [t.name, t]));
  return ASSISTANT_TOOL_NAMES.filter((n) => allowed.includes(n)).map((n) => byName.get(n)!).filter(Boolean);
}
