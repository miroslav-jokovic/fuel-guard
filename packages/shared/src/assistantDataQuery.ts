import { z } from "zod";
import type { EditablePermissionKey } from "./rolePermissions.js";

/**
 * `query_data` — Ask 360's general data tool (D-AIN13, owner ruling 2026-11-30, Q-AIN11 in
 * `docs/plans/architecture/AI-NATIVE-PLATFORM-PLAN.md`).
 *
 * ── WHY ──────────────────────────────────────────────────────────────────────────────────────────
 * The owner asked "which drivers use ONE9 truck stops all the time" and Ask 360 refused: no tool joined
 * a station to a driver. Every tool until now answered ONE question shape, hand-written, so each new
 * question needed a developer — the owner's words: "AI should be able to do these reports without
 * hardcoded rules", and "answer all questions that it can reach in our database". This is the general
 * answer: the model composes a query — filter, group, count/sum/average, ratio, sort — over a dataset,
 * and this file runs it. "Drivers at ONE9" is then a query, not a feature.
 *
 * ── WHAT KEEPS IT SAFE (all in code, none in the model) ──────────────────────────────────────────
 * · The model never writes SQL. It sends this STRUCTURE; field names are checked against the dataset's
 *   catalogue before anything runs, and an unknown one is refused in words so the model can correct it.
 * · A dataset's rows come from its owning module's org-scoped read (the service role bypasses RLS, so
 *   the read filters `org_id` itself) — the model cannot reach another carrier or another table.
 * · A dataset lists the fields it exposes; a field not listed does not exist. Never-exposed fields
 *   (D-AI7: SSN, date of birth, licence) are simply never in a catalogue.
 * · Bounded: at most 366 days, 3 group fields, 8 measures, 50 rows returned.
 *
 * ── WHAT IT DOES NOT REPLACE (D-AIN4 as narrowed by the same ruling) ─────────────────────────────
 * Figures with ONE official definition — fuel spend totals and price per gallon, MPG, cost per mile, IFTA
 * — stay their page tools' (`fuel_report`, `ifta_report`): a re-derived MPG is how M4's four copies
 * disagreed. The dataset descriptions say so, so the model is pointed there.
 *
 * This file is PURE: catalogue types, the query's Zod, and `runDataQuery` over rows already read. The
 * API reads; shared computes, so the arithmetic is unit-tested without a database.
 */

// ── the catalogue ──────────────────────────────────────────────────────────────────────────────

export type DataFieldType = "text" | "number" | "date";

export interface DataField {
  type: DataFieldType;
  /** What the model is shown: meaning, units, and for text the values it holds when they are a list. */
  description: string;
  /**
   * A NAMED permission the field needs beyond its dataset's page (Q-AIN12 (b), owner 2026-12-01): a load's
   * rate is on the Loads page only for a holder of `dispatch.load_rates`. For a caller without it the field
   * is removed from their catalogue (`datasetForCaller`) — it does not exist for them, exactly as a D-AI7
   * field does not exist for anyone — and the dataset's read does not fetch it.
   */
  requires?: EditablePermissionKey;
}

export interface DataDataset {
  key: string;
  /** When to use it, and what NOT to use it for. */
  description: string;
  fields: Record<string, DataField>;
}

export type DataRow = Record<string, string | number | null>;

/**
 * The dataset as THIS caller may query it: every field whose `requires` they hold, nothing else. The engine
 * then refuses a removed field by name like any unknown one, and the owning read sees which fields it must
 * fetch from this catalogue — so a withheld figure is never read, never sent to the model, never counted.
 */
export function datasetForCaller(ds: DataDataset, held: Partial<Record<EditablePermissionKey, boolean>>): DataDataset {
  const fields = Object.fromEntries(Object.entries(ds.fields).filter(([, f]) => !f.requires || held[f.requires] === true));
  return Object.keys(fields).length === Object.keys(ds.fields).length ? ds : { ...ds, fields };
}

const DATA_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/**
 * The calendar fields every dated dataset offers beside its day (`month`, `week`, `weekday`), from a
 * YYYY-MM-DD that is ALREADY the right calendar day (a fill's station date, a load's carrier delivery
 * day) — no clock here. One definition, so "per week" means the same Monday in every dataset.
 */
export function dataCalendarFields(ymd: string): { month: string; week: string; weekday: string } {
  const d = new Date(`${ymd}T12:00:00Z`);
  const dow = d.getUTCDay();
  const monday = new Date(d.getTime() - ((dow + 6) % 7) * 86_400_000);
  return { month: ymd.slice(0, 7), week: monday.toISOString().slice(0, 10), weekday: DATA_WEEKDAYS[dow]! };
}

/** The field descriptions that go with `dataCalendarFields`, worded once for every dataset. */
export const DATA_CALENDAR_FIELDS: Record<"month" | "week" | "weekday", DataField> = {
  month: { type: "text", description: "YYYY-MM of date." },
  week: { type: "date", description: "The Monday starting date's week, YYYY-MM-DD." },
  weekday: { type: "text", description: "Mon, Tue, Wed, Thu, Fri, Sat or Sun." },
};

// ── the query ──────────────────────────────────────────────────────────────────────────────────

export const DATA_QUERY_LIMITS = { groupBy: 3, measures: 8, ratios: 4, conditions: 8, rows: 50, defaultRows: 25 } as const;

export const DATA_OPS = ["eq", "neq", "in", "not_in", "gt", "gte", "lt", "lte", "contains", "is_empty", "not_empty"] as const;
export const DATA_FNS = ["count", "sum", "avg", "min", "max", "count_distinct"] as const;

const scalar = z.union([z.string(), z.number()]);
export const dataConditionSchema = z.object({
  field: z.string().describe("A field of the dataset (or, in having, an output column)."),
  op: z.enum(DATA_OPS).describe("Text compares ignore case. in/not_in take a list in value; is_empty/not_empty take none."),
  value: z.union([scalar, z.array(scalar)]).describe("A string, number or list. Dates are YYYY-MM-DD.").optional(),
});
export type DataCondition = z.infer<typeof dataConditionSchema>;

export const dataMeasureSchema = z.object({
  as: z.string().describe("The output column's name, e.g. one9_fills."),
  fn: z.enum(DATA_FNS),
  field: z.string().describe("Required for every fn except count.").optional(),
  where: z.array(dataConditionSchema).describe("Count/sum only rows matching these too — e.g. fills at one brand beside all fills.").optional(),
});
export type DataMeasure = z.infer<typeof dataMeasureSchema>;

export const dataRatioSchema = z.object({
  as: z.string(),
  numerator: z.string().describe("A measure's `as`."),
  denominator: z.string().describe("A measure's `as`. A zero denominator gives null."),
});

export const dataQuerySchema = z.object({
  where: z.array(dataConditionSchema).describe("Keep only rows matching ALL of these, before grouping.").optional(),
  group_by: z.array(z.string()).describe(`Up to ${DATA_QUERY_LIMITS.groupBy} fields; omit for one total row.`).optional(),
  measures: z.array(dataMeasureSchema).describe(`Up to ${DATA_QUERY_LIMITS.measures}. Default: count as rows.`).optional(),
  ratios: z.array(dataRatioSchema).describe("numerator ÷ denominator per group, 0-1 — e.g. a share of fills.").optional(),
  having: z.array(dataConditionSchema).describe("Keep only groups whose output columns match, after grouping.").optional(),
  order_by: z
    .array(z.object({ column: z.string(), desc: z.boolean().optional() }))
    .describe("Output columns to sort by; default the first measure, highest first.")
    .optional(),
  limit: z.number().int().describe(`Rows to return, at most ${DATA_QUERY_LIMITS.rows} (default ${DATA_QUERY_LIMITS.defaultRows}).`).optional(),
});
export type DataQuery = z.infer<typeof dataQuerySchema>;

export interface DataQueryResult {
  columns: string[];
  rows: DataRow[];
  /** Groups before `limit`: "showing 25 of 140". */
  groups_total: number;
  /** Rows read from the dataset, and how many survived `where`. */
  rows_read: number;
  rows_matched: number;
}

export type DataQueryOutcome = { ok: true; result: DataQueryResult } | { ok: false; error: string };

// ── running it ─────────────────────────────────────────────────────────────────────────────────

const norm = (v: unknown): unknown => (typeof v === "string" ? v.trim().toLowerCase() : v);
const isEmpty = (v: unknown) => v == null || (typeof v === "string" && v.trim() === "");

/** One condition against one value. Text ignores case; a number compared with a numeric string still compares. */
export function dataConditionHolds(value: unknown, c: Pick<DataCondition, "op" | "value">): boolean {
  if (c.op === "is_empty") return isEmpty(value);
  if (c.op === "not_empty") return !isEmpty(value);
  if (value == null) return c.op === "neq" || c.op === "not_in";
  const list = Array.isArray(c.value) ? c.value : [c.value];
  const v = norm(value);
  const same = (x: unknown) => {
    const y = norm(x);
    return typeof v === "number" && typeof y === "string" && y !== "" && !Number.isNaN(Number(y)) ? v === Number(y) : v === y;
  };
  switch (c.op) {
    case "eq": return same(c.value);
    case "neq": return !same(c.value);
    case "in": return list.some(same);
    case "not_in": return !list.some(same);
    case "contains": return typeof v === "string" && String(norm(c.value) ?? "") !== "" && v.includes(String(norm(c.value)));
    default: {
      const a = typeof value === "number" ? value : String(value);
      const b = typeof value === "number" ? Number(c.value) : String(c.value);
      if (typeof a === "number" && Number.isNaN(b as number)) return false;
      if (c.op === "gt") return a > b;
      if (c.op === "gte") return a >= b;
      if (c.op === "lt") return a < b;
      return a <= b;
    }
  }
}

const NEEDS_VALUE = new Set(["eq", "neq", "in", "not_in", "gt", "gte", "lt", "lte", "contains"]);

/** Every name the query uses, checked against the catalogue BEFORE any row is touched. */
function validate(ds: DataDataset, q: DataQuery): string | null {
  const known = (f: string) => Object.hasOwn(ds.fields, f);
  const list = Object.keys(ds.fields).join(", ");
  const unknown = (f: string) => `Unknown field "${f}" in ${ds.key}. Fields: ${list}.`;
  const conds = (cs: readonly DataCondition[] | undefined, where: string): string | null => {
    if ((cs?.length ?? 0) > DATA_QUERY_LIMITS.conditions) return `At most ${DATA_QUERY_LIMITS.conditions} conditions in ${where}.`;
    for (const c of cs ?? []) {
      if (!known(c.field)) return unknown(c.field);
      if (NEEDS_VALUE.has(c.op) && c.value === undefined) return `${where}: "${c.field} ${c.op}" needs a value.`;
    }
    return null;
  };
  const groupBy = q.group_by ?? [];
  if (groupBy.length > DATA_QUERY_LIMITS.groupBy) return `At most ${DATA_QUERY_LIMITS.groupBy} group_by fields.`;
  for (const g of groupBy) if (!known(g)) return unknown(g);
  const e = conds(q.where, "where");
  if (e) return e;
  const measures = q.measures ?? [];
  if (measures.length > DATA_QUERY_LIMITS.measures) return `At most ${DATA_QUERY_LIMITS.measures} measures.`;
  if ((q.ratios?.length ?? 0) > DATA_QUERY_LIMITS.ratios) return `At most ${DATA_QUERY_LIMITS.ratios} ratios.`;
  for (const m of measures) {
    if (m.fn !== "count" && !m.field) return `Measure "${m.as}" (${m.fn}) needs a field.`;
    if (m.field && !known(m.field)) return unknown(m.field);
    if (m.field && (m.fn === "sum" || m.fn === "avg") && ds.fields[m.field]!.type !== "number") {
      return `Measure "${m.as}": ${m.fn} needs a number field; ${m.field} is ${ds.fields[m.field]!.type}.`;
    }
    const me = conds(m.where, `measure "${m.as}"`);
    if (me) return me;
  }
  const outputs = [...groupBy, ...(measures.length ? measures.map((m) => m.as) : ["rows"]), ...(q.ratios ?? []).map((r) => r.as)];
  if (new Set(outputs).size !== outputs.length) return `Output column names must be unique: ${outputs.join(", ")}.`;
  const measureNames = new Set(measures.length ? measures.map((m) => m.as) : ["rows"]);
  for (const r of q.ratios ?? []) {
    if (!measureNames.has(r.numerator) || !measureNames.has(r.denominator)) return `Ratio "${r.as}" must name two measures.`;
  }
  for (const h of q.having ?? []) if (!outputs.includes(h.field)) return `having: "${h.field}" is not an output column (${outputs.join(", ")}).`;
  for (const o of q.order_by ?? []) if (!outputs.includes(o.column)) return `order_by: "${o.column}" is not an output column (${outputs.join(", ")}).`;
  return null;
}

interface Acc { n: number; sum: number; min: number | string | null; max: number | string | null; distinct: Set<unknown> }

const round = (x: number) => Math.round(x * 1e4) / 1e4;

/**
 * Runs a validated query over a dataset's rows: `where` → group → measures → ratios → `having` → sort →
 * `limit`. A group's key is its fields' values; a null is its own group ("no driver on the fill" is a
 * row, never dropped), so a column of sums adds up to the whole.
 */
export function runDataQuery(ds: DataDataset, rows: readonly DataRow[], q: DataQuery): DataQueryOutcome {
  const bad = validate(ds, q);
  if (bad) return { ok: false, error: bad };
  const groupBy = q.group_by ?? [];
  const measures: DataMeasure[] = q.measures?.length ? q.measures : [{ as: "rows", fn: "count" }];
  const kept = rows.filter((r) => (q.where ?? []).every((c) => dataConditionHolds(r[c.field], c)));

  const groups = new Map<string, { key: DataRow; acc: Acc[] }>();
  for (const r of kept) {
    const k = JSON.stringify(groupBy.map((g) => r[g] ?? null));
    let g = groups.get(k);
    if (!g) {
      g = { key: Object.fromEntries(groupBy.map((f) => [f, r[f] ?? null])), acc: measures.map(() => ({ n: 0, sum: 0, min: null, max: null, distinct: new Set() })) };
      groups.set(k, g);
    }
    measures.forEach((m, i) => {
      if (!(m.where ?? []).every((c) => dataConditionHolds(r[c.field], c))) return;
      const a = g!.acc[i]!;
      if (m.fn === "count") { a.n++; return; }
      const v = r[m.field!];
      if (v == null || v === "") return;
      a.n++;
      if (m.fn === "count_distinct") { a.distinct.add(norm(v)); return; }
      if (typeof v === "number") a.sum += v;
      if (a.min == null || v < a.min) a.min = v;
      if (a.max == null || v > a.max) a.max = v;
    });
  }
  // No group_by and no rows still answers: one total row of zeros, not "nothing".
  if (groupBy.length === 0 && groups.size === 0) groups.set("[]", { key: {}, acc: measures.map(() => ({ n: 0, sum: 0, min: null, max: null, distinct: new Set() })) });

  let out: DataRow[] = [...groups.values()].map(({ key, acc }) => {
    const row: DataRow = { ...key };
    measures.forEach((m, i) => {
      const a = acc[i]!;
      row[m.as] =
        m.fn === "count" ? a.n
        : m.fn === "count_distinct" ? a.distinct.size
        : m.fn === "sum" ? round(a.sum)
        : m.fn === "avg" ? (a.n > 0 ? round(a.sum / a.n) : null)
        : m.fn === "min" ? a.min : a.max;
    });
    for (const r of q.ratios ?? []) {
      const num = row[r.numerator], den = row[r.denominator];
      row[r.as] = typeof num === "number" && typeof den === "number" && den !== 0 ? round(num / den) : null;
    }
    return row;
  });
  out = out.filter((r) => (q.having ?? []).every((c) => dataConditionHolds(r[c.field], c)));

  const order = q.order_by?.length ? q.order_by : [{ column: measures[0]!.as, desc: true }];
  out.sort((a, b) => {
    for (const o of order) {
      const x = a[o.column], y = b[o.column];
      if (x === y) continue;
      // Nulls last whichever way the column runs.
      if (x == null) return 1;
      if (y == null) return -1;
      const c = x < y ? -1 : 1;
      return o.desc ? -c : c;
    }
    return 0;
  });
  const limit = Math.min(Math.max(q.limit ?? DATA_QUERY_LIMITS.defaultRows, 1), DATA_QUERY_LIMITS.rows);
  const columns = [...groupBy, ...measures.map((m) => m.as), ...(q.ratios ?? []).map((r) => r.as)];
  return { ok: true, result: { columns, rows: out.slice(0, limit), groups_total: out.length, rows_read: rows.length, rows_matched: kept.length } };
}
