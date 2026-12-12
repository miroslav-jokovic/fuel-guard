import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { FleetpalClient } from "../client.js";
import { runIngest, STAGE_BATCH } from "./run.js";
import { workOrdersIngest, jobItemsIngest, serviceHistoryIngest } from "./repair.js";
import { ingestPmSchedules } from "./equipment.js";
import { ingestShops } from "./reference.js";
import { ingestDefects, ingestExpirations, REREAD_LIMIT } from "./condition.js";

/**
 * The repair-record ingest (FLEETPAL-INTEGRATION-PLAN.md F6).
 *
 * 0349's matrix proves the DATABASE cannot double a history or take its tenant from a payload. This
 * file proves the four things above it that the database cannot see:
 *
 *   1. The walk starts from the stored watermark, so a delta sweep asks for a delta.
 *   2. The watermark moves to the highest `updated` SEEN — never to `now()`, which would skip every
 *      row the vendor stamped while we were walking, and never at all when the stage call failed.
 *   3. A resource with no `updated` field writes a WINDOW position rather than a watermark; reading
 *      one as the other is the bug `fleetpal_sync_state`'s two columns exist to prevent.
 *   4. A payload the contract rejects surfaces as a named error on the sync state, not as a throw
 *      inside a scheduler tick — the difference between "validation: Part.type ..." on an operator's
 *      screen and "the sync stopped" with nothing to read.
 */

const ORG = "11111111-1111-1111-1111-111111111111";

const workOrder = (over: Record<string, unknown> = {}) => ({
  url: "https://openapi.fleetpal.io/v1/work-orders/dAP6VYUL",
  id: "dAP6VYUL",
  number: 5331,
  reference_number: "WO-5331",
  status: "CLOSED",
  unit: "zeabsRcL",
  shop: "farh5tje",
  priority: "LOW",
  repair_priority_class: "EMERGENCY",
  description: "CHECK TRUCK JUMP START",
  scheduled_start: null,
  started: "2026-09-20T17:00:00Z",
  expected_completion: null,
  completed: "2026-09-20T21:30:00Z",
  cancellation_reason: "",
  created: "2026-09-21T20:36:38Z",
  updated: "2026-09-21T21:30:29Z",
  ...over,
});

/** A `fetch` that answers one page and records what it was asked for. */
function scriptedFetch(bodies: unknown[]) {
  const urls: string[] = [];
  let i = 0;
  const impl = (async (input: unknown) => {
    urls.push(String(input));
    const body = bodies[Math.min(i++, bodies.length - 1)];
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => body,
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { impl, urls };
}

const page = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });

const clientWith = (bodies: unknown[]) => {
  const { impl, urls } = scriptedFetch(bodies);
  return {
    client: new FleetpalClient({ apiKey: "fp_test_key", baseUrl: "https://openapi.fleetpal.io", fetchImpl: impl }),
    urls,
  };
};

/** The state row a sweep reads before it starts, and the rpc answer it gets when it stages. */
const recorderWith = (opts: { state?: Record<string, unknown>[]; rpcError?: string } = {}) =>
  createSupabaseRecorder({
    tables: { fleetpal_sync_state: () => ({ data: opts.state ?? [], error: null }) },
    rpc: () =>
      opts.rpcError ? { data: null, error: { message: opts.rpcError } } : { data: 1, error: null },
  });

describe("walking from the stored position", () => {
  it("asks for a delta when a watermark exists", async () => {
    const { client, urls } = clientWith([page([workOrder()])]);
    const rec = recorderWith({
      state: [{ resource: "work-orders", watermark: "2026-09-01T00:00:00Z", window_end: null, last_run_at: null, last_error: null, rows_seen: 0 }],
    });
    await runIngest({ admin: rec.client, client, orgId: ORG }, workOrdersIngest);
    expect(urls[0]).toContain("updated_after=2026-09-01T00%3A00%3A00Z");
  });

  it("⚠ asks for everything on the first run — a missing row means 'never run', not an error", async () => {
    const { client, urls } = clientWith([page([workOrder()])]);
    const rec = recorderWith();
    await runIngest({ admin: rec.client, client, orgId: ORG }, workOrdersIngest);
    expect(urls[0]).not.toContain("updated_after");
  });

  it("reads and writes the sync state org-scoped — the service role bypasses RLS", async () => {
    const { client } = clientWith([page([workOrder()])]);
    const rec = recorderWith();
    await runIngest({ admin: rec.client, client, orgId: ORG }, workOrdersIngest);
    expectOrgScoped(rec, ORG);
  });
});

describe("the watermark", () => {
  it("⚠ moves to the highest `updated` SEEN, not to the clock", async () => {
    const { client } = clientWith([
      page([
        workOrder({ id: "A", updated: "2026-09-10T00:00:00Z" }),
        workOrder({ id: "B", updated: "2026-09-19T12:00:00Z" }),
        workOrder({ id: "C", updated: "2026-09-15T00:00:00Z" }),
      ]),
    ]);
    const rec = recorderWith();
    const result = await runIngest({ admin: rec.client, client, orgId: ORG }, workOrdersIngest);
    expect(result.advancedTo).toBe("2026-09-19T12:00:00Z");
    // `now()` would have skipped everything the vendor stamped between the last page and the read:
    // `updated_after` is exclusive, so those rows would never be delivered again.
    const written = rec.writtenRows("fleetpal_sync_state");
    expect(written.some((row) => row.watermark === "2026-09-19T12:00:00Z")).toBe(true);
  });

  it("⚠ does not move when the stage call failed", async () => {
    const { client } = clientWith([page([workOrder()])]);
    const rec = recorderWith({ rpcError: "duplicate key value violates unique constraint" });
    const result = await runIngest({ admin: rec.client, client, orgId: ORG }, workOrdersIngest);
    expect(result.error).toContain("duplicate key");
    expect(result.advancedTo).toBeNull();
    const writes = rec.writtenRows("fleetpal_sync_state");
    // The only write is the failure note; nothing carries a watermark.
    expect(writes.every((row) => row.watermark === undefined)).toBe(true);
    expect(writes.some((row) => typeof row.last_error === "string")).toBe(true);
  });

  it("⚠ stages a large walk in batches, not one call — 35,121 job items in one call hit the statement timeout (2026-10-04)", async () => {
    const rows = Array.from({ length: 2 * STAGE_BATCH + 500 }, (_, i) =>
      workOrder({ id: `W${i}`, updated: `2026-09-${String(1 + (i % 28)).padStart(2, "0")}T00:00:00Z` }));
    const { client } = clientWith([page(rows)]);
    const sizes: number[] = [];
    const rec = createSupabaseRecorder({
      tables: { fleetpal_sync_state: () => ({ data: [], error: null }) },
      rpc: (_fn: string, args: unknown) => {
        const n = (args as { p_rows: unknown[] }).p_rows.length;
        sizes.push(n);
        return { data: n, error: null };
      },
    });
    const result = await runIngest({ admin: rec.client, client, orgId: ORG }, workOrdersIngest);
    expect(sizes).toEqual([STAGE_BATCH, STAGE_BATCH, 500]);
    expect(result.staged).toBe(rows.length);
    expect(result.advancedTo).toBe("2026-09-28T00:00:00Z");
  });

  it("⚠ stops at the first refused batch and does not move — the batches already written are rewritten next sweep", async () => {
    const rows = Array.from({ length: 3 * STAGE_BATCH }, (_, i) => workOrder({ id: `W${i}` }));
    const { client } = clientWith([page(rows)]);
    let calls = 0;
    const rec = createSupabaseRecorder({
      tables: { fleetpal_sync_state: () => ({ data: [], error: null }) },
      rpc: () => (++calls === 2
        ? { data: null, error: { message: "canceling statement due to statement timeout" } }
        : { data: STAGE_BATCH, error: null }),
    });
    const result = await runIngest({ admin: rec.client, client, orgId: ORG }, workOrdersIngest);
    expect(calls).toBe(2);
    expect(result.error).toContain("statement timeout");
    expect(result.staged).toBe(STAGE_BATCH);
    expect(result.advancedTo).toBeNull();
    expect(rec.writtenRows("fleetpal_sync_state").every((row) => row.watermark === undefined)).toBe(true);
  });

  /**
   * Meters, 2026-10-05: 139,609 rows walked every two hours, a batch timed out on a database under
   * memory pressure, and because the position moved only after the LAST batch, no meter was ever
   * kept and every sweep started again from zero. Progress is now kept per batch, oldest first.
   */
  it("⚠ keeps the progress of the batches that succeeded when a later one is refused", async () => {
    const day = (i: number) => `2026-09-${String(1 + Math.floor(i / STAGE_BATCH) * 10).padStart(2, "0")}T00:00:00Z`;
    // Handed over newest first, so the run has to order them itself.
    const rows = Array.from({ length: 3 * STAGE_BATCH }, (_, i) => workOrder({ id: `W${i}`, updated: day(i) })).reverse();
    const { client } = clientWith([page(rows)]);
    let calls = 0;
    const firstBatch: string[] = [];
    const rec = createSupabaseRecorder({
      tables: { fleetpal_sync_state: () => ({ data: [], error: null }) },
      rpc: (_fn: string, args: unknown) => {
        calls += 1;
        if (calls === 1) firstBatch.push(...(args as { p_rows: { vendor_updated_at: string }[] }).p_rows.map((r) => r.vendor_updated_at));
        return calls === 2
          ? { data: null, error: { message: "canceling statement due to statement timeout" } }
          : { data: STAGE_BATCH, error: null };
      },
    });
    const result = await runIngest({ admin: rec.client, client, orgId: ORG }, workOrdersIngest);
    expect(new Set(firstBatch)).toEqual(new Set(["2026-09-01T00:00:00Z"]));
    expect(result.error).toContain("statement timeout");
    expect(result.staged).toBe(STAGE_BATCH);
    expect(result.advancedTo).toBe("2026-09-01T00:00:00Z");
    // `advance` updates, then inserts when no row existed; either way it is one position, 09-01.
    expect(new Set(rec.writtenRows("fleetpal_sync_state").map((row) => row.watermark).filter(Boolean))).toEqual(new Set(["2026-09-01T00:00:00Z"]));
    // The refusal is still on record after the position moved, so an operator still sees it.
    expect(rec.writtenRows("fleetpal_sync_state").at(-1)?.last_error).toContain("statement timeout");
    expectOrgScoped(rec, ORG);
  });

  it("⚠ never moves past a timestamp whose rows straddle a batch boundary — `updated_after` is exclusive", async () => {
    // The first batch ends in the middle of the 09-02 rows. Moving to 09-02 would make the next
    // sweep skip the 09-02 rows not staged yet, so the safe position is 09-01.
    const rows = [
      ...Array.from({ length: STAGE_BATCH - 10 }, (_, i) => workOrder({ id: `A${i}`, updated: "2026-09-01T00:00:00Z" })),
      ...Array.from({ length: 20 }, (_, i) => workOrder({ id: `B${i}`, updated: "2026-09-02T00:00:00Z" })),
    ];
    const { client } = clientWith([page(rows)]);
    let calls = 0;
    const rec = createSupabaseRecorder({
      tables: { fleetpal_sync_state: () => ({ data: [], error: null }) },
      rpc: () => (++calls === 2
        ? { data: null, error: { message: "canceling statement due to statement timeout" } }
        : { data: STAGE_BATCH, error: null }),
    });
    const result = await runIngest({ admin: rec.client, client, orgId: ORG }, workOrdersIngest);
    expect(result.advancedTo).toBe("2026-09-01T00:00:00Z");
  });

  it("⚠ does not move when the page was empty, but stamps that the sweep ran", async () => {
    const { client } = clientWith([page([])]);
    const rec = recorderWith({
      state: [{ resource: "work-orders", watermark: "2026-09-01T00:00:00Z", window_end: null, last_run_at: "2026-09-01T00:05:00Z", last_error: "server: 502", rows_seen: 4 }],
    });
    const before = Date.now();
    const result = await runIngest({ admin: rec.client, client, orgId: ORG }, workOrdersIngest);
    expect(result).toEqual({ resource: "work-orders", fetched: 0, staged: 0, advancedTo: null, error: null });
    const writes = rec.writtenRows("fleetpal_sync_state");
    expect(writes.length).toBeGreaterThan(0);
    // No position: moving it to "now" would skip what the vendor stamped between our last page and this read.
    expect(writes.every((row) => !("watermark" in row) && !("window_end" in row))).toBe(true);
    // Production 2026-12-11: six clean sweeps found no new purchase orders and wrote nothing, so the paperwork
    // freshness the D-ORC36 breaker reads aged past its bound on a healthy feed and held repair_bills all night.
    expect(Date.parse(String(writes[0]!.last_run_at))).toBeGreaterThanOrEqual(before);
    expect(writes[0]!.last_error).toBeNull(); // the walk that just succeeded answers the failure before it
    expectOrgScoped(rec, ORG);
  });
});

describe("a resource with no `updated` field", () => {
  it("⚠ writes a WINDOW position, never a watermark", async () => {
    // `Shop` has no `updated` and its endpoint takes no `updated_after`. A window position read back
    // as a watermark would make a later sweep filter by when we last looked, which for this
    // resource means asking for a parameter the vendor ignores — and for a resource that DOES
    // filter, skipping everything that changed without being re-created.
    const { client, urls } = clientWith([
      page([
        {
          url: "https://openapi.fleetpal.io/v1/shops/farh5tje",
          id: "farh5tje", name: "Silvicom, Inc", code: null, contact: "", email: "", phone: "",
          website: "", address: "", address_2: "", city: "Melrose Park", state: "IL",
          zip_code: "60160", country: "USA", hourly_labor_rate: 95, created: "2025-03-17T19:20:18Z",
        },
      ]),
    ]);
    const rec = recorderWith();
    const result = await ingestShops({ admin: rec.client, client, orgId: ORG });
    expect(result.error).toBeNull();
    expect(urls[0]).not.toContain("updated_after");
    const written = rec.writtenRows("fleetpal_sync_state")[0]!;
    expect(written.window_end).toEqual(expect.any(String));
    expect(written.watermark).toBeUndefined();
  });
});

describe("PM schedules carry their intervals", () => {
  const schedule = {
    url: "https://openapi.fleetpal.io/v1/pm-schedules/PM1",
    id: "PM1", unit: "zeabsRcL", name: "A Service", description: "", component: "ABC",
    reason_for_repair: "", last_done: "2026-08-01T00:00:00Z", auto_create_wo: true,
    created: "2025-03-17T19:20:18Z", updated: "2026-09-01T00:00:00Z",
    intervals: [
      { id: "IV1", type: "METER", value_int: 40233600, value_time_type: null, threshold_int: 1609344, threshold_time_type: null, last_done_meter_value: 600000000, order: 0 },
      { id: "IV2", type: "TIME", value_int: 6, value_time_type: "MONTH", threshold_int: 14, threshold_time_type: "DAY", last_done_meter_value: null, order: 1 },
    ],
  };

  it("stages the schedule and each interval, flattened out of one walk", async () => {
    const { client } = clientWith([page([schedule])]);
    const rec = recorderWith();
    const result = await ingestPmSchedules({ admin: rec.client, client, orgId: ORG });
    expect(result.error).toBeNull();
    const calls = rec.rpcs();
    expect(calls.map((c) => c.fn)).toEqual(["stage_fleetpal_pm_schedules", "stage_fleetpal_pm_intervals"]);
    const intervals = calls[1]!.args as { p_rows: Record<string, unknown>[] };
    expect(intervals.p_rows).toHaveLength(2);
    // ⚠ The metre interval keeps metres and the time interval keeps a COUNT. Reading the two the
    // same way is how a truck comes due every six metres.
    expect(intervals.p_rows[0]!.value_int).toBe(40233600);
    expect(intervals.p_rows[1]!.value_int).toBe(6);
    expect(intervals.p_rows[1]!.value_time_type).toBe("MONTH");
  });

  it("⚠ leaves the watermark where it was when the intervals failed to stage", async () => {
    // A schedule with no intervals never comes due. Advancing past it would make that permanent and
    // silent — which is precisely how `vehicles.next_pm_due_odometer` stayed dead from 0099.
    const rec = createSupabaseRecorder({
      tables: { fleetpal_sync_state: () => ({ data: [], error: null }) },
      rpc: (fn: string) =>
        fn === "stage_fleetpal_pm_intervals"
          ? { data: null, error: { message: "interval write failed" } }
          : { data: 1, error: null },
    });
    const { client } = clientWith([page([schedule])]);
    const result = await ingestPmSchedules({ admin: rec.client, client, orgId: ORG });
    expect(result.error).toContain("interval write failed");
    expect(result.advancedTo).toBeNull();
    const writes = rec.writtenRows("fleetpal_sync_state");
    expect(writes.every((row) => row.watermark === undefined)).toBe(true);
  });
});

describe("a payload the contract rejects", () => {
  it("⚠ becomes a named error on the sync state, not a throw in a scheduler tick", async () => {
    const { client } = clientWith([page([{ id: "X", number: "not-a-number" }])]);
    const rec = recorderWith();
    const result = await runIngest({ admin: rec.client, client, orgId: ORG }, workOrdersIngest);
    expect(result.error).toContain("validation");
    expect(result.advancedTo).toBeNull();
    const failure = rec.writtenRows("fleetpal_sync_state")[0]!;
    expect(String(failure.last_error)).toContain("validation");
  });
});

describe("what the mapping carries", () => {
  it("stages the human-facing work-order reference, not just the sequential number", async () => {
    const mapped = workOrdersIngest.map(workOrder() as never) as Record<string, unknown>;
    expect(mapped.reference_number).toBe("WO-5331");
    expect(mapped.unit_fleetpal_id).toBe("zeabsRcL");
  });

  it("⚠ keeps the odometer in canonical METRES", async () => {
    const mapped = serviceHistoryIngest.map({
      id: "SH1", work_order: "W", work_order_reference: "WO-1", unit: "U", unit_owner_name: "Silvicom",
      shop: null, customer: null, vendor: null, started: null, completed: "2026-09-20T21:30:00Z",
      name: "", description: "", source: "MANUAL", component: "", complaint: null,
      reason_for_repair: null, defect: null, issue: null, pm_schedule: null, billable: false,
      items_count: 1, total: 100, total_parts: 100, total_labor: null, total_fees: null,
      total_tax: null, total_services: null, total_labor_hours: null, odometer: 663_000_000,
      engine_hours: null, hubometer: null, apu_hours: null, created: "2026-09-21T00:00:00Z",
      updated: "2026-09-21T00:00:00Z",
    } as never) as Record<string, unknown>;
    expect(mapped.odometer).toBe(663_000_000);
    // ⚠ And it does NOT carry the owner's name: for an owner-operator's truck that is a person, and
    // the id beside it answers every question a maintenance report asks.
    expect(Object.keys(mapped)).not.toContain("unit_owner_name");
  });

  it("keeps a labour line's quantity as hours rather than normalising it to a count", () => {
    const mapped = jobItemsIngest.map({
      url: "u", id: "JI1", job: "J1", type: "LABOR", description: "Diagnose", part: null,
      part_number: null, universal_product_code: null, manufacturer: null,
      manufacturer_part_number: "", component: "", cause: null, unit_of_measure: "hr",
      quantity: 2.5, price: 95, total: 237.5, created: "2026-09-21T00:00:00Z",
      updated: "2026-09-21T00:00:00Z",
    } as never) as Record<string, unknown>;
    expect(mapped.quantity).toBe(2.5);
    expect(mapped.unit_of_measure).toBe("hr");
  });
});

describe("the bounded re-read tier (F7)", () => {
  const defect = (over: Record<string, unknown> = {}) => ({
    url: "https://openapi.fleetpal.io/v1/defects/DF1",
    id: "DF1",
    unit: "zeabsRcL",
    dvirs: ["DV1", "DV2"],
    name: "Air leak",
    description: "hissing",
    severity: "MAJOR",
    component: "013",
    complaint: "AB",
    detected_on: "2026-09-01T10:00:00Z",
    is_resolved: false,
    resolved_on: null,
    driver_comment: "hissing at the gladhand",
    repair_note: null,
    ...over,
  });

  it("⚠ pulls the open list AND everything detected since the last window — neither half is enough", async () => {
    // `is_resolved=false` alone never returns a defect repaired between two sweeps, so our copy
    // would show it open for ever. `detected_after` alone misses one detected before the window and
    // resolved inside it.
    const { client, urls } = clientWith([page([defect()]), page([defect({ id: "DF2" })])]);
    const rec = createSupabaseRecorder({
      tables: {
        fleetpal_sync_state: () => ({
          data: [{ resource: "defects", watermark: null, window_end: "2026-09-20T00:00:00Z", last_run_at: null, last_error: null, rows_seen: 0 }],
          error: null,
        }),
      },
      rpc: () => ({ data: 2, error: null }),
    });
    const result = await ingestDefects({ admin: rec.client, client, orgId: ORG });
    expect(result.error).toBeNull();
    expect(urls[0]).toContain("is_resolved=False");
    expect(urls[1]).toContain("detected_after=");
    // A day of overlap, because the two clocks are not the same clock.
    expect(urls[1]).toContain("2026-09-19T00%3A00%3A00");
  });

  it("⚠ merges the two halves by id, so an open recent defect is staged once", async () => {
    const { client } = clientWith([page([defect()]), page([defect()])]);
    const rec = createSupabaseRecorder({
      tables: {
        fleetpal_sync_state: () => ({
          data: [{ resource: "defects", watermark: null, window_end: "2026-09-20T00:00:00Z", last_run_at: null, last_error: null, rows_seen: 0 }],
          error: null,
        }),
      },
      rpc: () => ({ data: 1, error: null }),
    });
    await ingestDefects({ admin: rec.client, client, orgId: ORG });
    const staged = rec.rpcs().find((c) => c.fn === "stage_fleetpal_defects")!.args as { p_rows: unknown[] };
    expect(staged.p_rows).toHaveLength(1);
  });

  /** A fetch that answers by URL: the open walk, then one object (or a status) per id. */
  const fetchByUrl = (answer: (url: string) => { status: number; body: unknown }) => {
    const urls: string[] = [];
    const impl = (async (input: unknown) => {
      urls.push(String(input));
      const { status, body } = answer(String(input));
      return {
        ok: status < 400,
        status,
        headers: { get: () => null },
        json: async () => body,
        text: async () => JSON.stringify(body),
      } as unknown as Response;
    }) as unknown as typeof fetch;
    const client = new FleetpalClient({ apiKey: "fp_test_key", baseUrl: "https://openapi.fleetpal.io", fetchImpl: impl });
    return { client, urls };
  };
  const heldOpen = (ids: string[]) =>
    createSupabaseRecorder({
      tables: {
        fleetpal_sync_state: () => ({ data: [], error: null }),
        fleetpal_defects: () => ({ data: ids.map((fleetpal_id) => ({ fleetpal_id })), error: null }),
      },
      rpc: () => ({ data: 1, error: null }),
    });

  it("⚠ re-reads by id a defect we still hold open that the open walk no longer returns, and stages it resolved", async () => {
    // Production 2026-11-28: 92 held open against FleetPal's 69 — the 23 extra were all resolved,
    // detected years before any window, so neither the open walk nor `detected_after` ever saw them.
    const { client, urls } = fetchByUrl((url) =>
      url.includes("/v1/defects/OLD1/")
        ? { status: 200, body: defect({ id: "OLD1", detected_on: "2022-08-19T09:21:21Z", is_resolved: true, resolved_on: "2026-10-24T12:08:27Z" }) }
        : { status: 200, body: page([defect()]) },
    );
    const rec = heldOpen(["DF1", "OLD1"]);
    const result = await ingestDefects({ admin: rec.client, client, orgId: ORG });
    expect(result.error).toBeNull();
    // DF1 came back on the open walk, so only OLD1 is asked for by id.
    expect(urls.filter((u) => /\/v1\/defects\/[^/?]+\/$/.test(u))).toEqual(["https://openapi.fleetpal.io/v1/defects/OLD1/"]);
    const staged = rec.rpcs().find((c) => c.fn === "stage_fleetpal_defects")!.args as { p_rows: Record<string, unknown>[] };
    const old = staged.p_rows.find((r) => r.fleetpal_id === "OLD1")!;
    expect(old.is_resolved).toBe(true);
    expect(old.resolved_on).toBe("2026-10-24T12:08:27Z");
    expectOrgScoped(rec, ORG);
  });

  it("⚠ leaves a held-open defect FleetPal answers 404 for exactly as it is — gone is not repaired", async () => {
    const { client } = fetchByUrl((url) =>
      url.includes("/v1/defects/GONE/")
        ? { status: 404, body: { detail: "Not found." } }
        : { status: 200, body: page([defect()]) },
    );
    const rec = heldOpen(["DF1", "GONE"]);
    const result = await ingestDefects({ admin: rec.client, client, orgId: ORG });
    expect(result.error).toBeNull();
    const staged = rec.rpcs().find((c) => c.fn === "stage_fleetpal_defects")!.args as { p_rows: Record<string, unknown>[] };
    expect(staged.p_rows.map((r) => r.fleetpal_id)).toEqual(["DF1"]);
  });

  it("re-reads at most REREAD_LIMIT defects in one run, so an empty open list cannot flood the vendor", async () => {
    const ids = Array.from({ length: REREAD_LIMIT + 5 }, (_, i) => `H${i}`);
    const { client, urls } = fetchByUrl((url) => {
      const m = /\/v1\/defects\/([^/?]+)\/$/.exec(url);
      return m ? { status: 200, body: defect({ id: m[1], is_resolved: true }) } : { status: 200, body: page([]) };
    });
    const rec = heldOpen(ids);
    await ingestDefects({ admin: rec.client, client, orgId: ORG });
    expect(urls.filter((u) => /\/v1\/defects\/[^/?]+\/$/.test(u))).toHaveLength(REREAD_LIMIT);
  });

  it("⚠ writes a WINDOW position — a defect has no `updated` to watermark on", async () => {
    const { client } = clientWith([page([defect()]), page([])]);
    const rec = recorderWith();
    await ingestDefects({ admin: rec.client, client, orgId: ORG });
    const written = rec.writtenRows("fleetpal_sync_state")[0]!;
    expect(written.window_end).toEqual(expect.any(String));
    expect(written.watermark).toBeUndefined();
  });

  it("keeps the unresolvable DVIR ids as the opaque array they are", async () => {
    const { client } = clientWith([page([defect()]), page([])]);
    const rec = recorderWith();
    await ingestDefects({ admin: rec.client, client, orgId: ORG });
    const staged = rec.rpcs().find((c) => c.fn === "stage_fleetpal_defects")!.args as {
      p_rows: Record<string, unknown>[];
    };
    expect(staged.p_rows[0]!.dvir_fleetpal_ids).toEqual(["DV1", "DV2"]);
  });

  it("asks expirations only for the outstanding ones, and records the position even when there are none", async () => {
    // Zero rows on the live account (F4). The position still moves, so "we looked and there was
    // nothing" is distinguishable from "we never looked" on the collector's status read.
    const { client, urls } = clientWith([page([])]);
    const rec = recorderWith();
    const result = await ingestExpirations({ admin: rec.client, client, orgId: ORG });
    expect(urls[0]).toContain("is_completed=False");
    expect(result.fetched).toBe(0);
    expect(rec.writtenRows("fleetpal_sync_state")[0]!.window_end).toEqual(expect.any(String));
  });
});
