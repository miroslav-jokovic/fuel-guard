// RW-F1w (REPAIR-WORKER-PLAN D-RW51): the ports lane F's FleetPal writes declare (`fleetpal/write/ports.ts`), filled
// from the modules that own the facts. Here, in orchestration/, because `fleetpal` may import neither `maintenance`
// (the 360 order, lane W's 0737) nor reach past its own bill reader's contract (`lint:boundaries`): this file only
// maps one module's words onto another's — every rule stays where it was written.
//
// ── NOTHING IS SENT BY WIRING THIS ───────────────────────────────────────────────────────────────────────────────
// The executor runs only when the `repair_work_orders` playbook's mode is above Watch, and every playbook without a
// settings row is in Watch (D-ORC11); Watch asks the executor's precheck, which reads, and never `execute`. No
// FleetPal write leaves 360 before RB1 + RB8 + the owner's look at each request (RW-F0, Q-RW3).
import type { SupabaseClient } from "@supabase/supabase-js";
import { FLEETPAL_ISSUE_PRIORITIES } from "@silvicom/shared";
import type { Env } from "../env.js";
import {
  fleetpalWriterFor,
  readBillBytes,
  type BillFilePort,
  type BreakdownForIssue,
  type BreakdownIssuePort,
  type FleetpalIssueDeps,
  type FleetpalWriteDeps,
  type RepairOrderForFleetpal,
  type RepairOrderPort,
} from "../modules/fleetpal/index.js";
import {
  isRepairWorkOrderRefusal,
  readRepairOrderApproval,
  readRepairOrderForFleetpal,
  recordFleetpalIds,
  recordRepairOrderCompleted,
  type RepairWorkOrderForFleetpal,
} from "../modules/maintenance/index.js";
import { readBreakdownIssueActsByRun, readBreakdownIssueForWrite, recordBreakdownIssue, type BreakdownIssueForWrite } from "../modules/roadrepair/index.js";

/** Lane W's read (RW-W6) in lane F's words. The two shapes differ only in `started` → `startedAt`. */
export function repairOrderForFleetpalOf(o: RepairWorkOrderForFleetpal): RepairOrderForFleetpal {
  return {
    id: o.id,
    status: o.status,
    unitKind: o.unitKind,
    vehicleId: o.vehicleId,
    trailerId: o.trailerId,
    workPlace: o.workPlace,
    vendorLocationId: o.fleetpalVendorLocationId,
    jobLines: o.jobLines.map((l) => ({ componentFleetpalId: l.componentFleetpalId, description: l.description })),
    bill: o.bill,
    approvedAt: o.approvedAt,
    priority: o.priority,
    repairPriorityClass: o.repairPriorityClass,
    startedAt: o.started,
    fleetpal: { ...o.fleetpal },
  };
}

/** `RepairOrderPort` over lane W's four exports; each is org-scoped in maintenance (RW-W6 tests). */
export function repairOrderPort(admin: SupabaseClient): RepairOrderPort {
  return {
    read: async (orgId, id) => {
      const o = await readRepairOrderForFleetpal(admin, orgId, id);
      return o ? repairOrderForFleetpalOf(o) : null;
    },
    readApproval: (orgId, id, runId) => readRepairOrderApproval(admin, orgId, id, runId),
    recordFleetpalIds: async (orgId, runId, id, ids) => {
      const out = await recordFleetpalIds(admin, orgId, runId, id, ids);
      return isRepairWorkOrderRefusal(out) ? out : { version: out.version };
    },
    recordCompleted: async (orgId, runId, id) => {
      const out = await recordRepairOrderCompleted(admin, orgId, runId, id);
      return isRepairWorkOrderRefusal(out) ? out : { version: out.version, completed: out.completed };
    },
  };
}

/**
 * `BillFilePort` over lane B's `readBillBytes` (D-RW35). A source this org does not hold, or bytes whose SHA-256 no
 * longer matches the row, read as NO file: the write then stops `bill_file_missing` before anything is sent, because
 * a FleetPal invoice must carry exactly the file the approver saw. A storage failure is not "no file" — it throws, and
 * lane F's `read360` turns any throw from a port into `ReadFailed`: `retry_later` before a write, `unconfirmed` after
 * one, never a refusal (audit 2026-12-09 F#4 — this comment said "retries" before that was true).
 */
export function billFilePort(admin: SupabaseClient): BillFilePort {
  return {
    read: async (orgId, documentSourceId) => {
      const r = await readBillBytes(admin, orgId, documentSourceId);
      if (r.ok) return { bytes: new Uint8Array(r.bytes), filename: `bill-${r.sha256.slice(0, 16)}`, contentType: r.mime };
      if (r.code === "storage_failed") throw new Error(`bill file ${documentSourceId}: ${r.error}`);
      return null;
    },
  };
}

/** Everything lane F's executors need, for the runner (opsRegistry.ts `opsExecutors`). */
export function fleetpalWriteDeps(admin: SupabaseClient, env: Env): FleetpalWriteDeps {
  return { admin, orders: repairOrderPort(admin), billFiles: billFilePort(admin), writerFor: fleetpalWriterFor(admin, env) };
}

// ── D-RW55: `fleetpal.create_issue` reads and records on the BREAKDOWN CASE (lane R's R#6 reader b, PR 3291) ──────

/** The policy that records the FleetPal issue id: the road worker's run (0753 `record_breakdown_issue`). */
const ISSUE_RECORDER = "policy:repairs";

const issuePriority = (p: string | null): BreakdownForIssue["priority"] =>
  (FLEETPAL_ISSUE_PRIORITIES as readonly string[]).includes(p ?? "") ? (p as BreakdownForIssue["priority"]) : null;

/**
 * Lane R's read in lane F's words. The name and description are passed exactly (R#5: never cut, never rebuilt); a
 * priority FleetPal does not know becomes null, which stops the write — never a default (D-RW33).
 */
export function breakdownForIssueOf(b: BreakdownIssueForWrite): BreakdownForIssue {
  return {
    id: b.id,
    name: b.name,
    description: b.description,
    componentFleetpalId: b.component,
    unit: { unitKind: b.unitKind, vehicleId: b.vehicleId, trailerId: b.trailerId },
    priority: issuePriority(b.priority),
    approvedBy: b.approvedBy,
    version: b.version,
  };
}

/** `BreakdownIssuePort` over lane R's three exports; each is org-scoped in roadrepair (R#6 tests). */
export function breakdownIssuePort(admin: SupabaseClient): BreakdownIssuePort {
  return {
    read: async (orgId, breakdownId) => {
      const b = await readBreakdownIssueForWrite(admin, orgId, breakdownId);
      return b ? breakdownForIssueOf(b) : null;
    },
    readApproval: (orgId, breakdownId, runId) => readBreakdownIssueActsByRun(admin, orgId, breakdownId, runId),
    record: async (orgId, runId, breakdownId, fleetpalIssueId) => {
      const out = await recordBreakdownIssue(admin, orgId, ISSUE_RECORDER, runId, breakdownId, fleetpalIssueId);
      return "id" in out ? { version: out.version } : { refused: true, code: out.code, message: out.message };
    },
  };
}

/** What `fleetpal.create_issue`'s executor needs (opsRegistry.ts `opsExecutors`). */
export function fleetpalIssueDeps(admin: SupabaseClient, env: Env): FleetpalIssueDeps {
  return { admin, breakdowns: breakdownIssuePort(admin), writerFor: fleetpalWriterFor(admin, env) };
}
