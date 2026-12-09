import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { IN_LIST_CHUNK } from "../../lib/paging.js";
import { readFollowUpsByIds, readRecentCalls, toLine, type FollowUpRow } from "./lines.js";

/**
 * The desk's id-list reads stay inside the house's `.in()` chunks. On 2026-12-03 production had 405 open
 * lines; one `.in()` of all of them made a ~16 KB URL whose answer Node 22 refused (UND_ERR_HEADERS_OVERFLOW),
 * and the whole Follow-ups page answered 500 for everyone. 405 is the number pinned here.
 */
const ORG = "org-1";
const NOW = Date.parse("2026-12-03T17:00:00Z");
const OPEN = 405;
const ids = Array.from({ length: OPEN }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
const idsOf = (q: RecordedQuery, col: string) => q.filters().find((f) => f.col === col)!.val as string[];

describe("follow-up id-list reads", () => {
  it("reads the recent calls of 405 open lines in chunks, each line keeping its own call", async () => {
    // A function of the query: the recorder applies no filters, so a flat list would hand every chunk
    // every action and hide a chunk that lost its ids.
    const rec = createSupabaseRecorder({
      tables: {
        follow_up_actions: (q: RecordedQuery) =>
          idsOf(q, "follow_up_id").map((id) => ({ follow_up_id: id, action: "no_answer", created_at: "2026-12-03T16:00:00Z" })),
      },
    });
    const calls = await readRecentCalls(rec.client, ORG, ids, NOW);
    expectOrgScoped(rec, ORG);
    const reads = rec.forTable("follow_up_actions");
    expect(reads).toHaveLength(Math.ceil(OPEN / IN_LIST_CHUNK));
    for (const q of reads) expect(idsOf(q, "follow_up_id").length).toBeLessThanOrEqual(IN_LIST_CHUNK);
    expect(calls.size).toBe(OPEN);
    expect(calls.get(ids[404]!)).toEqual([{ action: "no_answer", at: "2026-12-03T16:00:00Z" }]);
  });

  it("reads the urgent bell's lines in chunks", async () => {
    const rec = createSupabaseRecorder({
      tables: { follow_ups: (q: RecordedQuery) => idsOf(q, "id").map((id) => ({ id })) },
    });
    const rows = await readFollowUpsByIds(rec.client, ORG, ids);
    expectOrgScoped(rec, ORG);
    for (const q of rec.forTable("follow_ups")) expect(idsOf(q, "id").length).toBeLessThanOrEqual(IN_LIST_CHUNK);
    expect(rows.map((r) => r.id).sort()).toEqual([...ids].sort());
  });

  it("makes no read when there are no lines", async () => {
    const rec = createSupabaseRecorder({ tables: {} });
    expect((await readRecentCalls(rec.client, ORG, [], NOW)).size).toBe(0);
    expect(await readFollowUpsByIds(rec.client, ORG, [])).toEqual([]);
    expect(rec.forTable("follow_up_actions")).toHaveLength(0);
  });
});

describe("a repair bill's line (lane B audit B#4, 0747)", () => {
  // Invented: a shop's bill the repair-bills worker could not place on a unit, keyed by its ledger row.
  const row: FollowUpRow = {
    id: "00000000-0000-4000-8000-0000000000b1", rule_key: "play:repair_bills", category: "maintenance", severity: "normal",
    subject_kind: "repair_bill", subject_samsara_id: "00000000-0000-4000-8000-0000000000c1", subject_name: "Example Truck Repair #A-100",
    driver_samsara_id: null, driver_name: null, status: "new", outcome: null, warning_count: 0, active_count: 0,
    first_at: "2026-12-09T14:00:00Z", last_at: "2026-12-09T14:00:00Z", contacted_at: null, closed_at: null, assignee_id: null,
    version: 1, due_at: null, snoozed_until: null, snoozed_at: null, snooze_reason: null, outcome_code: null, source_kind: null,
    source_id: null, run_id: null, escalation_level: 0, escalated_at: null, closed_by_policy: null,
  };
  const none: Parameters<typeof toLine>[2] = {
    trucksBySamsaraId: new Map(), trailersBySamsaraId: new Map(), driversBySamsaraId: new Map(), trucksById: new Map(), driversById: new Map(),
  };

  it("is nobody's unit and nobody to call — never \"not in roster\"", () => {
    const line = toLine(row, new Map(), none, "user-1", NOW, { names: new Map(), recentCalls: new Map() });
    expect(line).toMatchObject({ subjectKind: "repair_bill", subjectName: "Example Truck Repair #A-100", inRoster: true, truck: null, trailer: null, driver: null });
  });
});
