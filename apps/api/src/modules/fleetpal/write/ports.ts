import type { z } from "zod";
import type { FLEETPAL_ISSUE_PRIORITIES, FLEETPAL_REPAIR_PRIORITY_CLASSES, FLEETPAL_WORK_ORDER_PRIORITIES } from "@silvicom/shared";

/**
 * What lane F's executors need from modules they may not import (REPAIR-WORKER-PLAN RW-F1, D-RW20).
 *
 * The 360 repair work order is `maintenance`'s (0737, lane W): the `fleetpal` collector writes no table it does
 * not own (D-FP2) and reads another module's tables only through its exported interface (D-ARC3,
 * `lint:boundaries`). So the order arrives through `RepairOrderPort`, filled from lane W's maintenance exports by
 * the adapter in `orchestration/fleetpalWritePorts.ts` (MAIN's, D-RW51):
 *   • `readRepairOrderForFleetpal(admin, orgId, id)` → `read(orgId, id)`, its DTO mapped to `RepairOrderForFleetpal`;
 *   • `readRepairOrderApproval(admin, orgId, id, runId)` → `readApproval(orgId, id, runId)`;
 *   • `recordFleetpalIds(admin, orgId, runId, id, ids)` → `recordFleetpalIds(orgId, runId, id, ids)`, which reads
 *     the version itself and calls 0737's `fleetpal_recorded` act as the worker run;
 *   • `recordRepairOrderCompleted(admin, orgId, runId, id)` → `recordCompleted(orgId, runId, id)`, 0737's `completed`
 *     act as the worker run (F#5).
 * (W#12 dropped `getRepairWorkOrder`, which this comment named until 2026-12-10.)
 *
 * The bill's bytes are document-reading's (`document_sources`, 0448): `BillFilePort` reads one by its source id.
 */

export type FleetpalWorkOrderPriority = (typeof FLEETPAL_WORK_ORDER_PRIORITIES)[number];
export type FleetpalRepairPriorityClass = (typeof FLEETPAL_REPAIR_PRIORITY_CLASSES)[number];
export type FleetpalIssuePriority = (typeof FLEETPAL_ISSUE_PRIORITIES)[number];

/** 0737's statuses. */
export type RepairOrderStatus = "draft" | "awaiting_approval" | "approved" | "in_fleetpal" | "completed" | "rejected" | "cancelled";

/** One 360 repair work order as the FleetPal writes read it — 0737's columns, in lane F's words. */
export interface RepairOrderForFleetpal {
  id: string;
  status: RepairOrderStatus;
  unitKind: "truck" | "trailer";
  vehicleId: string | null;
  trailerId: string | null;
  /** `vendor` = an outside store, named by its FleetPal vendor-location id; `own_shop` = our own FleetPal shop. */
  workPlace: "vendor" | "own_shop" | null;
  vendorLocationId: string | null;
  /** 0737's `job_lines`: FleetPal's opaque VMRS component id (never TMC words, D-FP8) and our words for the repair. */
  jobLines: ReadonlyArray<{ componentFleetpalId: string | null; description: string }>;
  /** The bill this order was drafted from or later given, whole or absent (0737 `repair_work_orders_bill_whole`). */
  bill: { invoiceNumber: string; invoiceDate: string; amount: number; sha256: string; documentSourceId: string } | null;
  approvedAt: string | null;
  /**
   * ⚠ NOT ON 0737 TODAY. FleetPal requires `priority` and `repair_priority_class` on every work order and `started`
   * on an OPEN one, and production's outside work orders use all three classes (90 days, read-only 2026-12-07:
   * NON_SCHEDULED 334, EMERGENCY 60, SCHEDULED 39), so choosing one in code would be a guess about each repair.
   * They come from the approved order; null → the write stops with `order_missing_<field>` (BLOCKED-ON lane W).
   */
  priority: FleetpalWorkOrderPriority | null;
  repairPriorityClass: FleetpalRepairPriorityClass | null;
  startedAt: string | null;
  fleetpal: {
    workOrderId: string | null;
    purchaseOrderId: string | null;
    invoiceId: string | null;
    /** By job-line index, as 0737's `fleetpal_job_ids` holds them: `{"0": "<id>"}`. */
    jobIds: Readonly<Record<string, string>>;
    /**
     * D-RW52/D-RW64: the FleetPal work order the OFFICE opened, as the order was drafted with it (lane W's
     * `workOrderFromDraft`, read from the append-only `drafted` event); null when 360 is to open one. When set, the
     * write reuses that work order and the jobs already on it, matched by component, and never creates either. It is
     * the draft's fact, not `workOrderId`: once our own run records the work order it opened, that column holds an id
     * too, and only the draft says whose it was. Same name and place as lane W's DTO, so MAIN's adapter
     * (`orchestration/fleetpalWritePorts.ts`, `fleetpal: { ...o.fleetpal }`) carries it with no line of its own.
     */
    workOrderFromDraft: string | null;
  };
}

/** The ids one step wrote or found — lane W's `RepairFleetpalIds` (job ids keyed by the line's index). */
export interface FleetpalIdsToRecord {
  workOrderId?: string;
  purchaseOrderId?: string;
  invoiceId?: string;
  jobIds?: Record<number, string>;
}

/** Lane W's `RepairWorkOrderRefusal`: 0737's SQLSTATEs in words (`conflict`, `fleetpal_conflict`, …). */
export interface RepairOrderRefusal {
  refused: true;
  code: string;
  message: string;
}

/**
 * The order's approval as `write/approval.ts` proves it (D-RW32, D-RW41): the raw approver (0737
 * `repair_work_orders.approved_by`, the user id the `approved` act records — W's DTO carries only their name), the
 * order's `version` now, and how many `fleetpal_recorded` events `runId` itself wrote
 * (`repair_work_order_events.run_id`). Read by lane W's module, whose tables these are, org-scoped.
 */
export interface RepairOrderApproval {
  approvedBy: string | null;
  version: number;
  recordedByRun: number;
}

export interface RepairOrderPort {
  /** This org's order, or null. MUST be org-scoped: the service role bypasses RLS. */
  read(orgId: string, repairWorkOrderId: string): Promise<RepairOrderForFleetpal | null>;
  /**
   * ⚠ A TYPED PORT: lane W exports no reader of the raw approver or of a run's own events today (BLOCKED-ON lane W,
   * asked through MAIN in RW-F1's PR). This org's order's approval, or null. MUST be org-scoped.
   */
  readApproval(orgId: string, repairWorkOrderId: string, runId: string): Promise<RepairOrderApproval | null>;
  /**
   * Lane W's `recordFleetpalIds` (RW-W2), as the worker run `runId` (0737 requires a person or a run, and checks
   * the run is this org's). The same id again is a no-op; a different one is refused `fleetpal_conflict` (RW006).
   */
  recordFleetpalIds(orgId: string, runId: string, repairWorkOrderId: string, ids: FleetpalIdsToRecord): Promise<{ version: number } | RepairOrderRefusal>;
  /**
   * Lane W's `recordRepairOrderCompleted` (audit F#5, D-RW63): 0737's `completed` act, `in_fleetpal → completed`, as
   * the worker run `runId`, once FleetPal shows the work order COMPLETED or CLOSED. It reads the version itself; an
   * order already `completed` answers `completed: false` and writes nothing, so a retry is not a failure.
   */
  recordCompleted(orgId: string, runId: string, repairWorkOrderId: string): Promise<{ version: number; completed: boolean } | RepairOrderRefusal>;
}

/** The unit a write is for, in 360's ids: `targets.ts`'s `fleetpalUnitOf` maps it to FleetPal's. */
export type UnitRef = Pick<RepairOrderForFleetpal, "unitKind" | "vehicleId" | "trailerId">;

/**
 * One breakdown case as `fleetpal.create_issue` reads it (D-RW55). The case is lane R's (roadrepair, 0753), so it
 * arrives through this port; MAIN adapts it to lane R's reader once 0753 is on staging.
 *   • `name` — the issue's name exactly as the person approved it (0753: 1–150 characters, FleetPal's
 *     `IssueRequest.name` max 150). Sent as it is: never cut, never rebuilt (audit 2026-12-09 R#5 — the port used to
 *     carry one `words` and cut it at 150, so FleetPal could get a name nobody approved).
 *   • `description` — the approved description (0753: at most 1000 characters, may be empty); our marker is
 *     appended to it.
 *   • `componentFleetpalId` — FleetPal's opaque VMRS component id (never TMC words, D-FP8); null stops the write.
 *   • `priority` — FleetPal's issue priority as the case was approved; null stops the write (never a default, D-RW33).
 *   • `approvedBy` — the raw user id of the person who decided "can wait" (D-RW36), null while nobody has.
 *   • `version` — the case's version now; the proof compares it with the plan's (D-RW41).
 */
export interface BreakdownForIssue {
  id: string;
  name: string;
  description: string;
  componentFleetpalId: string | null;
  unit: UnitRef;
  priority: FleetpalIssuePriority | null;
  approvedBy: string | null;
  version: number;
}

/**
 * ⚠ A TYPED PORT (D-RW55): lane R's breakdown reader and recorder land after 0753. Every method MUST be org-scoped:
 * the service role bypasses RLS.
 */
export interface BreakdownIssuePort {
  /** This org's case, or null. */
  read(orgId: string, breakdownId: string): Promise<BreakdownForIssue | null>;
  /** How many acts `runId` itself wrote on the case (its own `record`s): the only acts allowed after the plan. */
  readApproval(orgId: string, breakdownId: string, runId: string): Promise<{ recordedByRun: number } | null>;
  /**
   * Records the FleetPal issue id on the case as the worker run `runId`. The same id again is a no-op that writes no
   * act; a different one is refused (`fleetpal_conflict`), as lane W's `recordFleetpalIds` does for an order.
   */
  record(orgId: string, runId: string, breakdownId: string, fleetpalIssueId: string): Promise<{ version: number } | RepairOrderRefusal>;
}

export interface BillFile {
  bytes: Uint8Array;
  filename: string;
  contentType: string;
}

export interface BillFilePort {
  /** The stored bill by its document-reading source id, org-scoped; null when this org holds no such source. */
  read(orgId: string, documentSourceId: string): Promise<BillFile | null>;
}

/**
 * The FleetPal calls a write makes — `FleetpalClient`'s `walk`/`get`/`send`, plus the one multipart upload
 * `POST /v1/purchase-order-invoices/{id}/attachments` needs. `send` is attempted ONCE (`client.ts`, "A write is
 * attempted ONCE"); `walk` and `get` retry as every read does.
 */
export interface FleetpalWriter {
  walk<T>(path: string, schema: z.ZodType<T>, params?: Record<string, string | number | undefined>): Promise<T[]>;
  get<T>(path: string, schema: z.ZodType<T>): Promise<T>;
  send<T>(method: "POST" | "PATCH", path: string, body: unknown, schema: z.ZodType<T>): Promise<T>;
  upload<T>(path: string, file: BillFile, schema: z.ZodType<T>): Promise<T>;
}
