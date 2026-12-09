import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../../testing/supabaseRecorder.js";
import { readRepairOrderApproval, readRepairOrderForFleetpal } from "./fleetpalReads.js";

// RW-W6 (D-RW51): the two org-scoped reads lane F's RepairOrderPort is built on. The recorder applies no filters
// itself, so each fixture below answers only the rows the query's own `.eq()`s select — as Postgres would.

const ORG = "00000000-0000-4000-8000-0000000000a1";
const OTHER_ORG = "00000000-0000-4000-8000-0000000000a2";
const ORDER = "00000000-0000-4000-8000-0000000000b1";
const RUN = "00000000-0000-4000-8000-0000000000c1";
const OTHER_RUN = "00000000-0000-4000-8000-0000000000c2";
const APPROVER = "00000000-0000-4000-8000-0000000000d1";
const SOURCE = "00000000-0000-4000-8000-0000000000e1";
const TRUCK = "00000000-0000-4000-8000-0000000000f1";

const ROW = {
  org_id: ORG,
  id: ORDER,
  status: "in_fleetpal",
  version: 7,
  unit_kind: "truck",
  vehicle_id: TRUCK,
  trailer_id: null,
  work_place: "vendor",
  fleetpal_vendor_location_id: "vl-1",
  job_lines: [{ component_fleetpal_id: "cmp-1", description: "Replace air dryer", amount: "412.50" }, { description: "Road call" }],
  bill_invoice_number: "INV-1",
  bill_invoice_date: "2026-12-07",
  bill_amount: "612.50",
  bill_sha256: "a".repeat(64),
  document_source_id: SOURCE,
  priority: "HIGH",
  repair_priority_class: "EMERGENCY",
  started: "2026-12-07T14:30:00+00:00",
  approved_at: "2026-12-07T15:00:00+00:00",
  approved_by: APPROVER,
  fleetpal_work_order_id: "wo-1",
  fleetpal_purchase_order_id: "po-1",
  fleetpal_invoice_id: null,
  fleetpal_job_ids: { "0": "job-1" },
};

const EVENTS = [
  { org_id: ORG, work_order_id: ORDER, kind: "fleetpal_recorded", run_id: RUN },
  { org_id: ORG, work_order_id: ORDER, kind: "fleetpal_recorded", run_id: RUN },
  { org_id: ORG, work_order_id: ORDER, kind: "fleetpal_recorded", run_id: OTHER_RUN },
  { org_id: ORG, work_order_id: ORDER, kind: "approved", run_id: RUN },
  { org_id: OTHER_ORG, work_order_id: ORDER, kind: "fleetpal_recorded", run_id: RUN },
];

/** The rows whose every `.eq()` column matches — what the query would select. */
const matching = (rows: ReadonlyArray<Record<string, unknown>>, q: RecordedQuery) =>
  rows.filter((r) => q.filters().every((f) => r[f.col] === f.val));

const db = () =>
  createSupabaseRecorder({
    tables: {
      repair_work_orders: (q) => matching([ROW], q),
      repair_work_order_events: (q) => ({ data: null, count: matching(EVENTS, q).length }),
    },
  });

describe("the FleetPal writes' reads of a repair work order (RW-W6, D-RW51)", () => {
  it("reads the order in 0737's words: raw approver, FleetPal ids, job ids by line, the whole bill", async () => {
    const rec = db();
    expect(await readRepairOrderForFleetpal(rec.client, ORG, ORDER)).toEqual({
      id: ORDER,
      status: "in_fleetpal",
      version: 7,
      unitKind: "truck",
      vehicleId: TRUCK,
      trailerId: null,
      workPlace: "vendor",
      fleetpalVendorLocationId: "vl-1",
      jobLines: [
        { componentFleetpalId: "cmp-1", description: "Replace air dryer", amount: 412.5 },
        { componentFleetpalId: null, description: "Road call", amount: null },
      ],
      bill: { invoiceNumber: "INV-1", invoiceDate: "2026-12-07", amount: 612.5, sha256: "a".repeat(64), documentSourceId: SOURCE },
      priority: "HIGH",
      repairPriorityClass: "EMERGENCY",
      started: "2026-12-07T14:30:00+00:00",
      approvedAt: "2026-12-07T15:00:00+00:00",
      approvedBy: APPROVER,
      fleetpal: { workOrderId: "wo-1", purchaseOrderId: "po-1", invoiceId: null, jobIds: { "0": "job-1" } },
    });
    expect(rec.queries[0]!.filters()).toContainEqual({ col: "id", val: ORDER });
    expectOrgScoped(rec, ORG);
  });

  it("another org's id reads null, for the order and for its approval", async () => {
    const rec = db();
    expect(await readRepairOrderForFleetpal(rec.client, OTHER_ORG, ORDER)).toBeNull();
    expect(await readRepairOrderApproval(rec.client, OTHER_ORG, ORDER, RUN)).toBeNull();
    expect(rec.forTable("repair_work_order_events")).toHaveLength(0);
    expectOrgScoped(rec, OTHER_ORG);
  });

  it("an order with no bill reads bill null and no job ids as an empty map", async () => {
    const bare = { ...ROW, bill_invoice_number: null, bill_invoice_date: null, bill_amount: null, bill_sha256: null, document_source_id: null, fleetpal_job_ids: {} };
    const rec = createSupabaseRecorder({ tables: { repair_work_orders: (q) => matching([bare], q) } });
    const out = await readRepairOrderForFleetpal(rec.client, ORG, ORDER);
    expect(out?.bill).toBeNull();
    expect(out?.fleetpal.jobIds).toEqual({});
  });

  it("the approval counts only this run's fleetpal_recorded events on this order, in this org", async () => {
    const rec = db();
    expect(await readRepairOrderApproval(rec.client, ORG, ORDER, RUN)).toEqual({ approvedBy: APPROVER, version: 7, recordedByRun: 2 });
    expect(await readRepairOrderApproval(rec.client, ORG, ORDER, OTHER_RUN)).toEqual({ approvedBy: APPROVER, version: 7, recordedByRun: 1 });
    const counted = rec.forTable("repair_work_order_events")[0]!;
    expect(counted.filters()).toEqual(
      expect.arrayContaining([
        { col: "work_order_id", val: ORDER },
        { col: "kind", val: "fleetpal_recorded" },
        { col: "run_id", val: RUN },
      ]),
    );
    expect(counted.ops).toContainEqual({ method: "select", args: ["id", { count: "exact", head: true }] });
    expectOrgScoped(rec, ORG);
  });

  it("a count the database did not return is an error, never zero", async () => {
    const rec = createSupabaseRecorder({
      tables: { repair_work_orders: (q) => matching([ROW], q), repair_work_order_events: { data: null } },
    });
    await expect(readRepairOrderApproval(rec.client, ORG, ORDER, RUN)).rejects.toThrow(/no count returned/);
  });
});
