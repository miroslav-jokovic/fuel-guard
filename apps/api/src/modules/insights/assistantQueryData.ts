/**
 * `query_data` (D-AIN13, owner ruling 2026-11-30): Ask 360 composes its own query over a dataset instead
 * of waiting for a hand-built tool per question. The engine and the query's shape are shared
 * (`@silvicom/shared` `assistantDataQuery.ts`, which carries the WHY); this file is the wiring — which
 * datasets exist, who owns each read, the carrier's calendar, and the words the model is shown.
 *
 * ── ADDING A DATASET ─────────────────────────────────────────────────────────────────────────────
 * The owning module exports a catalogue (`DataDataset`) and an org-scoped read of rows for a date range;
 * it is listed in `DATASETS` below AND in shared `ASSISTANT_DATASETS` with the page its rows are read for.
 * That page's gate is the dataset's gate (`assistantDatasetsFor`, 2026-12-01, when the loads joined the
 * fills): the caller is SHOWN only their datasets (`queryDataCapabilityFor`, built per caller as
 * `open_view` is), and a call naming another is refused here before any read — a dataset is never
 * reachable by a role its own page would refuse. `DATASETS` is keyed by the shared type, so a dataset on
 * one list and not the other does not compile.
 *
 * NO PAGE: `ASSISTANT_TOOL_PAGE.query_data` is null by the same ruling, which narrowed D-AIN4 to the
 * figures with one official definition. Each answer instead carries the rows it was computed from
 * (`rows_read`, `rows_matched`, the group count) so the reader can see what it rests on.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  ASSISTANT_DATASET_NAMES,
  ASSISTANT_REPORT_PERIODS,
  dataQuerySchema,
  organizationTimezone,
  resolveAssistantRange,
  runDataQuery,
  todayInZone,
  type AssistantDataset,
  type DataDataset,
  type DataRow,
} from "@silvicom/shared";
import { assistantCapability } from "../../lib/assistantCapability.js";
import { FUEL_FILLS_DATASET, readFuelFills } from "../fuel-spend/index.js";
import { LOADS_DATASET, readLoadsDataset } from "../loads/index.js";

/** The carrier's inclusive days, and the clock a dataset dates its instants on (loads; fills are station days). */
interface DataRange {
  from: string;
  to: string;
  timezone: string;
}

interface DatasetSource {
  dataset: DataDataset;
  read(admin: SupabaseClient, orgId: string, range: DataRange): Promise<DataRow[]>;
}

/** Every dataset `query_data` reaches. One entry per owning module's read; the key is the dataset's own. */
export const DATASETS: Record<AssistantDataset, DatasetSource> = {
  fuel_fills: { dataset: FUEL_FILLS_DATASET, read: (admin, orgId, r) => readFuelFills(admin, orgId, r.from, r.to) },
  loads: { dataset: LOADS_DATASET, read: readLoadsDataset },
};

/** The catalogue in words, for the description: each of the caller's datasets, when to use it, and its fields. */
function catalogue(datasets: readonly AssistantDataset[]): string {
  return datasets
    .map((k) => DATASETS[k].dataset)
    .map((d) =>
      `Dataset ${d.key}: ${d.description} Fields: ` +
      Object.entries(d.fields).map(([k, f]) => `${k} (${f.type}) — ${f.description}`).join("; "),
    )
    .join("\n");
}

export async function assistantQueryData(
  admin: SupabaseClient,
  orgId: string,
  input: z.output<typeof queryDataInput>,
  now: Date = new Date(),
  /** The caller's datasets (`assistantDatasetsFor`): D-AI1's second check, as `open_view` re-checks its views. */
  datasets: readonly AssistantDataset[] = ASSISTANT_DATASET_NAMES,
): Promise<unknown> {
  const key = input.dataset as AssistantDataset;
  if (!datasets.includes(key)) return { error: `That dataset is not available with this person's access. Datasets: ${datasets.join(", ") || "none"}.` };
  const source = DATASETS[key];
  const { data: org } = await admin.from("organizations").select("operating_hours").eq("id", orgId).maybeSingle();
  const timezone = organizationTimezone((org as { operating_hours?: object | null } | null)?.operating_hours);
  const range = resolveAssistantRange(input, todayInZone(now, timezone));
  if (!range.ok) return { error: range.error };

  // Validate before reading: a misspelt field costs no database read (the engine checks again).
  const dry = runDataQuery(source.dataset, [], input);
  if (!dry.ok) return { error: dry.error };
  const rows = await source.read(admin, orgId, { from: range.from, to: range.to, timezone });
  const out = runDataQuery(source.dataset, rows, input);
  if (!out.ok) return { error: out.error };
  const r = out.result;
  return {
    dataset: source.dataset.key,
    period: range.label,
    from: range.from,
    to: range.to,
    timezone,
    ...r,
    ...(r.groups_total > r.rows.length ? { note: `Showing ${r.rows.length} of ${r.groups_total} groups.` } : {}),
  };
}

const rangeFields = {
  period: z.enum(ASSISTANT_REPORT_PERIODS).describe("Calendar period on the carrier's clock (default last 30 days). Ignored when from/to are given.").optional(),
  days: z.number().int().describe("Only for period=last_n_days (default 30).").optional(),
  from: z.string().describe("First day, YYYY-MM-DD (with to).").optional(),
  to: z.string().describe("Last day, YYYY-MM-DD, inclusive. At most 366 days.").optional(),
};

const inputFor = (datasets: readonly AssistantDataset[]) =>
  dataQuerySchema.extend({ dataset: z.enum(datasets as [AssistantDataset, ...AssistantDataset[]]), ...rangeFields });

/** Every dataset's input: what the static capability (and `assistantQueryData`'s callers) parse against. */
export const queryDataInput = inputFor(ASSISTANT_DATASET_NAMES);

/**
 * The capability as THIS caller is shown it: only their datasets in the enum and the catalogue, so the
 * model never learns a field it may not query; the run re-checks the same list. Stable per role, as the
 * cached tool block needs. A caller with no dataset is never offered the tool (`callerMayUseTool`).
 */
export function queryDataCapabilityFor(datasets: readonly AssistantDataset[]) {
  return assistantCapability({
    name: "query_data",
    description:
      "Answer a question no other tool answers by querying a dataset yourself: filter rows (where), group them " +
      "(group_by), count/sum/avg/min/max/count_distinct (measures, each optionally limited by its own where), divide " +
      "two measures (ratios, 0-1), keep groups (having), sort (order_by), limit. Example — which drivers use ONE9 " +
      "most: group_by [driver], measures one9_fills = count where brand eq one9, all_fills = count, ratios share = " +
      "one9_fills/all_fills, having one9_fills gt 0, order_by share desc. Say the period and that the figures are " +
      "counted from the records. If a field is refused, fix the call using the field list.\n" + catalogue(datasets),
    input: datasets.length ? inputFor(datasets) : queryDataInput,
    run: (admin, orgId, input) => assistantQueryData(admin, orgId, input, new Date(), datasets),
  });
}

/** The registry's entry: every dataset. A request runs the caller's own (`queryDataCapabilityFor`). */
export const queryDataCapability = queryDataCapabilityFor(ASSISTANT_DATASET_NAMES);
