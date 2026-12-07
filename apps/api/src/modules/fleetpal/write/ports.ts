import type { z } from "zod";
import type { FLEETPAL_REPAIR_PRIORITY_CLASSES, FLEETPAL_WORK_ORDER_PRIORITIES } from "@silvicom/shared";

/**
 * What lane F's executors need from modules they may not import (REPAIR-WORKER-PLAN RW-F1, D-RW20).
 *
 * The 360 repair work order is `maintenance`'s (0737, lane W): the `fleetpal` collector writes no table it does
 * not own (D-FP2) and reads another module's tables only through its exported interface (D-ARC3,
 * `lint:boundaries`). So the order arrives through `RepairOrderPort`, and its FleetPal ids go back through the same
 * port's `recordFleetpalIds` — lane W's export in RW-W2, which calls 0737's `act_on_repair_work_order(…,
 * 'fleetpal_recorded', …)` as a worker run. Until W2 lands this is a TYPED PORT with no production
 * implementation, and the composition that hands it to the executors is `orchestration/`'s (the registry, MAIN's).
 *
 * The bill's bytes are document-reading's (`document_sources`, 0448): `BillFilePort` reads one by its source id.
 */

export type FleetpalWorkOrderPriority = (typeof FLEETPAL_WORK_ORDER_PRIORITIES)[number];
export type FleetpalRepairPriorityClass = (typeof FLEETPAL_REPAIR_PRIORITY_CLASSES)[number];

/** 0737's statuses. */
export type RepairOrderStatus = "draft" | "awaiting_approval" | "approved" | "in_fleetpal" | "completed" | "rejected" | "cancelled";

/** One 360 repair work order as the FleetPal writes read it — 0737's columns, in lane F's words. */
export interface RepairOrderForFleetpal {
  id: string;
  /** 0737's `version`: `act_on_repair_work_order` refuses a stale one (RW002). */
  version: number;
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
  };
}

/** The ids one step wrote or found — 0737's `fleetpal_recorded` payload keys. */
export interface FleetpalIdsToRecord {
  work_order_id?: string;
  purchase_order_id?: string;
  invoice_id?: string;
  job_ids?: Record<string, string>;
}

export interface RepairOrderPort {
  /** This org's order, or null. MUST be org-scoped: the service role bypasses RLS. */
  read(orgId: string, repairWorkOrderId: string): Promise<RepairOrderForFleetpal | null>;
  /**
   * Lane W's `recordFleetpalIds` (RW-W2): records the ids against the order at `version` and answers the new
   * version. Throws on a refusal (0737: RW002 stale version, RW006 a different id already recorded).
   */
  recordFleetpalIds(orgId: string, repairWorkOrderId: string, version: number, ids: FleetpalIdsToRecord): Promise<{ version: number }>;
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
