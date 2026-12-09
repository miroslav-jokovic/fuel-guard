import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { readDutySegments } from "./dutySegmentsRead.js";

// The two reads that replaced 2026-12-09's one capped, unbounded query: segments starting inside the window, paged to
// the end, and per driver the newest segment before it, kept only while it is still open at the window's start.

const ORG = "org-1";
const FROM = "2026-12-08T06:00:00.000Z";
const TO = "2026-12-09T06:00:00.000Z";
const seg = (driver_id: string, status: string, started_at: string, ended_at: string | null) => ({ driver_id, status, started_at, ended_at });

const ops = (q: RecordedQuery) => q.ops.map((o) => o.method);
const arg = (q: RecordedQuery, m: string) => q.ops.find((o) => o.method === m)?.args;

/** Answers each read by what it asked: the "before" read by its driver, the "inside" read page by page. */
function db(insidePages: unknown[][], before: Record<string, unknown>) {
  let page = 0;
  return createSupabaseRecorder({
    tables: {
      hos_duty_segments: (q) => {
        if (ops(q).includes("limit")) return [before[String(q.filters().find((f) => f.col === "driver_id")?.val)]].filter(Boolean);
        return insidePages[page++] ?? [];
      },
    },
  });
}

describe("readDutySegments (bounded, paged)", () => {
  it("keeps the earlier segment still open at the window's start, drops one that closed before it, and reads every page", async () => {
    const full = Array.from({ length: 1000 }, (_, i) => seg("d1", "on_duty", new Date(Date.parse(FROM) + i * 1000).toISOString(), null));
    const rec = db([full, [seg("d2", "sleeper", "2026-12-08T20:00:00.000Z", null)]], {
      d1: seg("d1", "off_duty", "2026-12-07T20:00:00.000Z", "2026-12-08T07:00:00.000Z"),
      d2: seg("d2", "driving", "2026-12-07T10:00:00.000Z", "2026-12-07T18:00:00.000Z"),
    });
    const out = await readDutySegments(rec.client, ORG, ["d1", "d2", "d1"], FROM, TO);
    expect(out).toHaveLength(1002);
    expect(out).toContainEqual({ driverId: "d1", status: "off_duty", startedAt: "2026-12-07T20:00:00.000Z", endedAt: "2026-12-08T07:00:00.000Z" });
    expect(out).toContainEqual({ driverId: "d2", status: "sleeper", startedAt: "2026-12-08T20:00:00.000Z", endedAt: null });
    expect(out.some((s) => s.status === "driving")).toBe(false);
    expectOrgScoped(rec, ORG);
  });

  it("bounds the inside read on both sides and asks each driver for one earlier row only", async () => {
    const rec = db([[]], {});
    await readDutySegments(rec.client, ORG, ["d1", "d2"], FROM, TO);
    const reads = rec.queries.filter((q) => q.table === "hos_duty_segments");
    const inside = reads.filter((q) => !ops(q).includes("limit"));
    const before = reads.filter((q) => ops(q).includes("limit"));
    expect(inside.length).toBeGreaterThan(0);
    for (const q of inside) expect(q.ops.map((o) => [o.method, o.args[0], o.args[1]])).toEqual(expect.arrayContaining([["gte", "started_at", FROM], ["lt", "started_at", TO]]));
    expect(before).toHaveLength(2);
    for (const q of before) {
      expect(arg(q, "lt")).toEqual(["started_at", FROM]);
      expect(arg(q, "limit")).toEqual([1]);
    }
  });

  it("no drivers, no query", async () => {
    const rec = db([], {});
    expect(await readDutySegments(rec.client, ORG, [], FROM, TO)).toEqual([]);
    expect(rec.queries).toHaveLength(0);
  });
});
