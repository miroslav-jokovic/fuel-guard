import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { readFleetpalCleanup } from "./shopBacklog.js";

/**
 * The Shop's FleetPal cleanup list (`FleetpalCleanupDto`). The recorder does not filter, so the work
 * order fixture is a FUNCTION of the statuses the query asked for: a read that forgot its status
 * filter would get the CLOSED and CANCELED orders back and list them, which is what the first case
 * catches. The clock is passed in, so "more than seven days" is tested at its edge.
 */
const ORG = "org-1";
const NOW = new Date("2026-11-28T12:00:00Z");

const wo = (id: string, status: string, over: Record<string, unknown> = {}) => ({
  id,
  status,
  reference_number: `WO-${id}`,
  unit_fleetpal_id: "fpu-1",
  description: "Brake chamber",
  completed: null,
  vendor_created_at: "2026-11-01T10:00:00Z",
  ...over,
});
const ORDERS = [
  wo("late", "COMPLETED", { completed: "2026-11-20T11:00:00Z" }), // 8 days: not closed
  wo("fresh", "COMPLETED", { completed: "2026-11-22T13:00:00Z" }), // under 7 days: fine for now
  wo("undated", "COMPLETED", { completed: null }), // cannot be aged, so not claimed late
  wo("blank", "OPEN", { description: "   " }),
  wo("both", "COMPLETED", { completed: "2026-10-01T00:00:00Z", description: null }),
  wo("old-closed", "CLOSED", { description: null, completed: "2025-01-01T00:00:00Z" }),
  wo("cancelled", "CANCELED", { description: null }),
];

function recorder() {
  return createSupabaseRecorder({
    tables: {
      fleetpal_work_orders: (q: RecordedQuery) => {
        const statuses = q.filters().find((f) => f.col === "status")?.val as string[] | undefined;
        return { data: ORDERS.filter((o) => !statuses || statuses.includes(o.status)), error: null };
      },
      fleetpal_units: () => ({ data: [{ fleetpal_id: "fpu-1", number: "777", vehicle_id: "truck-777", trailer_id: null }], error: null }),
    },
  });
}

describe("readFleetpalCleanup", () => {
  it("lists a completed order not closed after seven days, and an order with no description — nothing from history", async () => {
    const rec = recorder();
    const rows = await readFleetpalCleanup(rec.client, ORG, NOW);
    if ("error" in rows) throw new Error(rows.error.message);
    expect(rows.map((r) => [r.workOrderId, r.problem])).toEqual([
      ["late", "not_closed"],
      ["blank", "no_description"],
      ["both", "not_closed"],
      ["both", "no_description"],
    ]);
    expect(rows[0]).toMatchObject({ unitNumber: "777", vehicleId: "truck-777", since: "2026-11-20T11:00:00Z" });
    expectOrgScoped(rec, ORG);
  });

  it("returns the read error rather than a short list", async () => {
    const rec = createSupabaseRecorder({ tables: { fleetpal_work_orders: () => ({ data: null, error: { message: "boom" } }) } });
    expect(await readFleetpalCleanup(rec.client, ORG, NOW)).toEqual({ error: { message: "boom" } });
  });
});
