import { describe, it, expect, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RetentionRule } from "./dataRetentionRule.js";
import { RETENTION_RULES } from "./dataRetentionPolicy.js";
import {
  RETENTION_GRACE_MS,
  foldRetention,
  getRetentionHealth,
  resetRetentionHealthCache,
  retentionHealthy,
  tableState,
} from "./retentionHealth.js";
import { createSupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { testEnv } from "../../testing/testEnv.js";

/** DSW-F0 (DISPATCH-WORKERS-PLAN D-DSW75): the oldest row of a table that must keep up, against its window. */
const NOW = Date.parse("2026-12-09T12:00:00Z");
const DAY = 86_400_000;
const rule: RetentionRule = {
  table: "probe_postings",
  timeColumn: "fetched_at",
  keepDays: 7,
  strategy: "id",
  orgScoped: true,
  mustKeepUp: true,
  why: "test",
};
const iso = (ms: number) => new Date(ms).toISOString();
const env = testEnv();

describe("tableState", () => {
  it("an empty table is ok", () => expect(tableState(rule, null, NOW)).toBe("ok"));
  it("a row inside its window plus the daily tier's grace is ok", () =>
    expect(tableState(rule, iso(NOW - 7 * DAY - RETENTION_GRACE_MS + 1000), NOW)).toBe("ok"));
  it("a row past its window plus that grace is behind", () =>
    expect(tableState(rule, iso(NOW - 7 * DAY - RETENTION_GRACE_MS - 1000), NOW)).toBe("behind"));
  it("PostgREST's +00:00 form is read as the same instant", () =>
    expect(tableState(rule, "2026-11-01T00:00:00+00:00", NOW)).toBe("behind"));
});

describe("foldRetention", () => {
  it("no table carries the flag: none, which is healthy — zero reads as zero", () => {
    expect(foldRetention([]).state).toBe("none");
    expect(retentionHealthy("none")).toBe(true);
  });
  it("one table behind makes the whole verdict behind, even beside an unreadable one", () =>
    expect(foldRetention([{ table: "a", state: "unknown" }, { table: "b", state: "behind" }]).state).toBe("behind"));
  it("an unreadable table is unknown, and unknown is not healthy", () => {
    expect(foldRetention([{ table: "a", state: "ok" }, { table: "b", state: "unknown" }]).state).toBe("unknown");
    expect(retentionHealthy("unknown")).toBe(false);
    expect(retentionHealthy("behind")).toBe(false);
  });
});

describe("getRetentionHealth", () => {
  beforeEach(() => resetRetentionHealthCache());

  it("reads only the flagged tables, oldest row first", async () => {
    const rec = createSupabaseRecorder({
      tables: { probe_postings: { data: [{ fetched_at: iso(NOW - 30 * DAY) }] } },
    });
    const plain: RetentionRule = { table: "probe_cache", timeColumn: "at", keepDays: 1, strategy: "id", orgScoped: true, why: "test" };
    const h = await getRetentionHealth(env, NOW, [rule, plain], () => rec.client as unknown as SupabaseClient);
    expect(h).toEqual({ state: "behind", tables: [{ table: "probe_postings", state: "behind" }] });
    expect(rec.forTable("probe_cache")).toHaveLength(0);
    const q = rec.forTable("probe_postings")[0]!;
    const op = (m: string) => q.ops.find((o) => o.method === m)?.args;
    expect(op("order")).toEqual(["fetched_at", { ascending: true }]);
    expect(op("limit")).toEqual([1]);
  });

  it("a table it cannot read is unknown, never ok", async () => {
    const rec = createSupabaseRecorder({ tables: { probe_postings: { error: { message: "nope" } } } });
    const h = await getRetentionHealth(env, NOW, [rule], () => rec.client as unknown as SupabaseClient);
    expect(h.state).toBe("unknown");
  });

  it("with no Supabase configured it answers unknown for a flagged table, and does not throw", async () => {
    const h = await getRetentionHealth(env, NOW, [rule], () => {
      throw new Error("supabase unconfigured");
    });
    expect(h.state).toBe("unknown");
  });

  it("today's policy flags nothing until the dispatch tables declare their windows (DSW-F1)", async () => {
    expect(RETENTION_RULES.filter((r) => r.mustKeepUp)).toEqual([]);
    expect((await getRetentionHealth(env, NOW)).state).toBe("none");
  });
});
