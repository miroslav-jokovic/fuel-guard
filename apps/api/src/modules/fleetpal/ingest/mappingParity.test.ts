import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { issuesIngest } from "./condition.js";
import { metersIngest } from "./equipment.js";
import { jobItemsIngest, jobsIngest, serviceHistoryIngest, workOrdersIngest } from "./repair.js";
import { poInvoicesIngest, poItemsIngest, poPaymentsIngest, purchaseOrdersIngest } from "./purchasing.js";
import { vendorsIngest } from "./reference.js";
import { vendorLocationsIngest } from "./vendorLocations.js";
import type { ResourceIngest } from "./types.js";

/**
 * Every column a `stage_fleetpal_*` function accepts is a key its mapper sends (REPAIR-WORKER-PLAN RW-F2).
 *
 * ── WHY THIS EXISTS ────────────────────────────────────────────────────────────────────────────
 * `jsonb_to_recordset` reads a key the payload does not carry as NULL, silently. From F6 (2026-09)
 * to 2026-12-07 `jobsIngest.map` never sent `vendor_created_at` or `vendor_updated_at`, while 0349's
 * table and `stage_fleetpal_jobs` both carried them: production held 14,926 jobs with both null, and
 * no test could notice, because every test asserted the keys a mapper DOES send. This one derives the
 * other side from the migrations — the LAST definition of each function, the one production runs — so
 * a mapper that drops a column, or a migration that adds one no mapper fills, fails here by name.
 *
 * Here, in apps/api, beside the mappers: `packages/shared` is also built for React Native and cannot
 * read a file (the `adsSchemaParity.test.ts` pattern).
 */
const DIR = fileURLToPath(new URL("../../../../../../supabase/migrations/", import.meta.url));
const SQL = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(DIR + f, "utf8"));

/** The text between the parenthesis at `open` and its match, nested parentheses included. */
function balanced(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error(`unbalanced parenthesis at ${open}`);
}

/** Split on the commas outside parentheses, so `numeric(14,3)` stays one type. */
function topLevel(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "(") depth++;
    else if (list[i] === ")") depth--;
    else if (list[i] === "," && depth === 0) {
      parts.push(list.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(list.slice(from));
  return parts;
}

/** The column list of the last `jsonb_to_recordset(...) as r(...)` in the last definition of `public.<fn>`. */
function recordsetColumns(fn: string): string[] {
  const header = new RegExp(`create (?:or replace )?function public\\.${fn}\\s*\\(`, "g");
  let body: string | undefined;
  for (const file of SQL) {
    for (const m of file.matchAll(header)) {
      // The body runs to the closing dollar-quote; every staging function is written `as $$ … $$`.
      const open = file.indexOf("$$", m.index!);
      const close = open < 0 ? -1 : file.indexOf("$$", open + 2);
      if (close > open) body = file.slice(open + 2, close);
    }
  }
  expect(body, `${fn} is defined by a migration`).toBeDefined();
  const calls = [...body!.matchAll(/jsonb_to_recordset\(/g)];
  expect(calls.length, `${fn} stages through jsonb_to_recordset`).toBeGreaterThan(0);
  const call = calls.at(-1)!;
  const argsOpen = call.index! + call[0].length - 1;
  const after = body!.slice(argsOpen + balanced(body!, argsOpen).length + 2);
  const alias = /^\s*as\s+\w+\s*\(/.exec(after);
  expect(alias, `${fn}'s recordset declares its columns`).not.toBeNull();
  return topLevel(balanced(after, alias![0].length - 1))
    .map((c) => c.trim().split(/\s+/)[0]!)
    .filter((c) => c.length > 0)
    .sort();
}

/**
 * The keys a mapper writes, whatever the row holds: every field read answers a value, so a key is
 * absent only when the mapper never writes it. Shape checks are the contract tests' job, not this one's.
 */
function mappedKeys(spec: Pick<ResourceIngest<never>, "map">): string[] {
  const anyRow = new Proxy({}, { get: (_t, key) => (typeof key === "string" ? `v:${key}` : undefined) });
  return Object.keys(spec.map(anyRow as never)).sort();
}

const SPECS: ReadonlyArray<Pick<ResourceIngest<never>, "resource" | "rpc" | "map">> = [
  workOrdersIngest, jobsIngest, jobItemsIngest, serviceHistoryIngest,
  purchaseOrdersIngest, poInvoicesIngest, poPaymentsIngest, poItemsIngest,
  vendorsIngest, vendorLocationsIngest, metersIngest, issuesIngest,
];

describe("each FleetPal mapper sends every column its stage function accepts", () => {
  it.each(SPECS.map((s) => [s.resource, s] as const))("%s", (_resource, spec) => {
    const accepted = recordsetColumns(spec.rpc);
    const sent = mappedKeys(spec);
    expect(accepted.filter((c) => !sent.includes(c)), `${spec.rpc} columns the mapper never sends`).toEqual([]);
    expect(sent.filter((k) => !accepted.includes(k)), `keys ${spec.rpc} would discard`).toEqual([]);
  });

  it("⚠ stages when a job was created and last changed — null on all 14,926 production jobs until RW-F2", () => {
    const mapped = jobsIngest.map({
      url: "u", id: "J1", work_order: "W1", name: "Hubcap", description: "", source: "MANUAL",
      component: "c1", reason_for_repair: null, complaint: null, pm_schedule: null, defect: null,
      issue: null, billable: false, items_count: 1, total: 10,
      created: "2026-11-02T15:04:05Z", updated: "2026-11-03T09:00:00Z",
    } as never) as Record<string, unknown>;
    expect(mapped.vendor_created_at).toBe("2026-11-02T15:04:05Z");
    expect(mapped.vendor_updated_at).toBe("2026-11-03T09:00:00Z");
  });
});
