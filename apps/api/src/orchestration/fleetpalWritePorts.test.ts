import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { RepairWorkOrderForFleetpal } from "../modules/maintenance/index.js";
import type { BreakdownIssueForWrite } from "../modules/roadrepair/index.js";
import { createSupabaseRecorder, expectOrgScoped } from "../testing/supabaseRecorder.js";
import { billFilePort, breakdownForIssueOf, breakdownIssuePort, repairOrderForFleetpalOf } from "./fleetpalWritePorts.js";

// RW-F1w (D-RW51): the ports lane F's writes read, filled from lane W's and lane B's exports. Invented ids throughout
// (the repository is public).
const ORG = "org-1";

const order: RepairWorkOrderForFleetpal = {
  id: "rwo-1",
  status: "approved",
  version: 4,
  unitKind: "truck",
  vehicleId: "veh-1",
  trailerId: null,
  workPlace: "vendor",
  fleetpalVendorLocationId: "fp-loc-1",
  jobLines: [{ componentFleetpalId: "fp-comp-1", description: "Replace brake chamber", amount: 212.5 }],
  bill: { invoiceNumber: "INV-1", invoiceDate: "2026-12-01", amount: 212.5, sha256: "c".repeat(64), documentSourceId: "src-1" },
  priority: "HIGH" as RepairWorkOrderForFleetpal["priority"],
  repairPriorityClass: "NON_SCHEDULED" as RepairWorkOrderForFleetpal["repairPriorityClass"],
  started: "2026-12-01T14:00:00.000Z",
  approvedAt: "2026-12-01T15:00:00.000Z",
  approvedBy: "user-1",
  fleetpal: { workOrderId: null, purchaseOrderId: null, invoiceId: null, jobIds: { "0": "fp-job-1" }, workOrderFromDraft: null },
};

describe("repairOrderForFleetpalOf (RW-F1w)", () => {
  it("carries every field lane F's writes read, with the start time under lane F's name and no job amounts", () => {
    expect(repairOrderForFleetpalOf(order)).toEqual({
      id: "rwo-1",
      status: "approved",
      unitKind: "truck",
      vehicleId: "veh-1",
      trailerId: null,
      workPlace: "vendor",
      vendorLocationId: "fp-loc-1",
      jobLines: [{ componentFleetpalId: "fp-comp-1", description: "Replace brake chamber" }],
      bill: order.bill,
      approvedAt: "2026-12-01T15:00:00.000Z",
      priority: order.priority,
      repairPriorityClass: order.repairPriorityClass,
      startedAt: "2026-12-01T14:00:00.000Z",
      fleetpal: { workOrderId: null, purchaseOrderId: null, invoiceId: null, jobIds: { "0": "fp-job-1" }, workOrderFromDraft: null },
    });
  });
});

describe("billFilePort (RW-F1w over D-RW35's readBillBytes)", () => {
  const bytes = Buffer.from("%PDF-invented");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const blob = (b: Buffer) => ({ arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) });
  const source = (over: Record<string, unknown> = {}) => ({ id: "src-1", org_id: ORG, storage_path: "p", sha256: sha, mime: "application/pdf", ...over });

  it("reads this org's stored bill as the file the approver saw", async () => {
    const rec = createSupabaseRecorder({ tables: { document_sources: [source()] }, storage: { download: async () => ({ data: blob(bytes), error: null }) } });
    const file = await billFilePort(rec.client).read(ORG, "src-1");
    expect(file).toEqual({ bytes: new Uint8Array(bytes), filename: `bill-${sha.slice(0, 16)}`, contentType: "application/pdf" });
    expectOrgScoped(rec, ORG);
  });

  it("reads another org's source, or bytes that no longer match their hash, as no file — the write then sends nothing", async () => {
    const other = createSupabaseRecorder({ tables: { document_sources: [] } });
    expect(await billFilePort(other.client).read(ORG, "src-theirs")).toBeNull();
    const changed = createSupabaseRecorder({
      tables: { document_sources: [source({ sha256: "b".repeat(64) })] },
      storage: { download: async () => ({ data: blob(bytes), error: null }) },
    });
    expect(await billFilePort(changed.client).read(ORG, "src-1")).toBeNull();
  });

  it("throws on a storage failure instead of answering 'no file', so an outage is retried, never settled", async () => {
    const down = createSupabaseRecorder({
      tables: { document_sources: [source()] },
      storage: { download: async () => ({ data: null, error: { message: "upstream timeout" } }) },
    });
    await expect(billFilePort(down.client).read(ORG, "src-1")).rejects.toThrow(/upstream timeout/);
  });
});

describe("breakdownIssuePort (D-RW55, lane R's R#6 reader b) — the case in lane F's words", () => {
  const issue: BreakdownIssueForWrite = {
    id: "bd-1", name: "Air leak, rear axle", description: "Driver hears a hiss at the rear axle", component: "fp-comp-9",
    priority: "MEDIUM", approvedBy: "user-2", unitKind: "trailer", vehicleId: null, trailerId: "trl-1", version: 6,
  };

  it("maps the approved words, component, priority, unit and approver straight across — never cut, never rebuilt", () => {
    expect(breakdownForIssueOf(issue)).toEqual({
      id: "bd-1", name: "Air leak, rear axle", description: "Driver hears a hiss at the rear axle", componentFleetpalId: "fp-comp-9",
      unit: { unitKind: "trailer", vehicleId: null, trailerId: "trl-1" }, priority: "MEDIUM", approvedBy: "user-2", version: 6,
    });
  });

  it("⚠ a priority FleetPal does not know is null, so the write stops — never a default (D-RW33)", () => {
    expect(breakdownForIssueOf({ ...issue, priority: "URGENT" }).priority).toBeNull();
    expect(breakdownForIssueOf({ ...issue, priority: null }).priority).toBeNull();
  });

  it("records as policy:repairs, and a refusal from the case comes back as lane F's refusal", async () => {
    const rec = createSupabaseRecorder({ rpc: { record_breakdown_issue: { error: { code: "BD006", message: "another issue id" } } } });
    const out = await breakdownIssuePort(rec.client).record(ORG, "run-1", "bd-1", "fp-issue-1");
    expect(rec.rpcs()[0]).toEqual({ fn: "record_breakdown_issue", args: { p_org: ORG, p_policy: "policy:repairs", p_run: "run-1", p_id: "bd-1", p_fleetpal_issue: "fp-issue-1" } });
    expect(out).toMatchObject({ refused: true, code: "fleetpal_conflict" });
  });

  it("a recorded id answers the case's version", async () => {
    const rec = createSupabaseRecorder({ rpc: { record_breakdown_issue: { id: "bd-1", version: 7, recorded: true } } });
    expect(await breakdownIssuePort(rec.client).record(ORG, "run-1", "bd-1", "fp-issue-1")).toEqual({ version: 7 });
  });

  it("reads are org-scoped", async () => {
    const rec = createSupabaseRecorder({ tables: { breakdowns: [], breakdown_events: [] } });
    const port = breakdownIssuePort(rec.client);
    expect(await port.read(ORG, "bd-1")).toBeNull();
    expect(await port.readApproval(ORG, "bd-1", "run-1")).toBeNull();
    expectOrgScoped(rec, ORG);
  });
});
