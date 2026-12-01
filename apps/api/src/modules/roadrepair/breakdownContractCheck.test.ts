import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BREAKDOWN_CLOSE_REASONS,
  BREAKDOWN_EVENT_KINDS,
  BREAKDOWN_OPENED_FROM,
  BREAKDOWN_ORIGIN_SOURCES,
  BREAKDOWN_STATUSES,
} from "@silvicom/shared";

/**
 * The breakdown contract (`packages/shared/src/roadRepair/breakdownContract.ts`) says what 0675 enforces.
 * In the API rather than beside the contract because `@silvicom/shared` is compiled for React Native and
 * reads no files — the same reason `middleware/moduleKeysCheck.test.ts` lives here.
 */
const SQL = readFileSync(fileURLToPath(new URL("../../../../../supabase/migrations/0675_breakdowns.sql", import.meta.url)), "utf8");
const checkList = (column: string): string[] => {
  const m = new RegExp(`check \\(${column} in \\(([^)]*)\\)`).exec(SQL);
  if (!m) throw new Error(`no CHECK list for ${column} in 0675`);
  return [...m[1]!.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!);
};

describe("the breakdown contract says what 0675 enforces", () => {
  it.each([
    ["status", BREAKDOWN_STATUSES],
    ["opened_from", BREAKDOWN_OPENED_FROM],
    ["close_reason", BREAKDOWN_CLOSE_REASONS],
    ["origin_source", BREAKDOWN_ORIGIN_SOURCES],
    ["kind", BREAKDOWN_EVENT_KINDS],
  ] as const)("%s", (column, list) => {
    expect([...list].sort()).toEqual(checkList(column).sort());
  });
});
