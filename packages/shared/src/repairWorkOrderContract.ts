import { z } from "zod";
import { recordId } from "./recordId.js";

/**
 * The 360 repair work order (REPAIR-WORKER-PLAN D-RW24, RW-W2) — drafted in 360 by the `repair_bills` worker
 * from a bill, the `repairs` worker from a breakdown case, or a person; approved by a holder of
 * `maintenance.approve_work_orders` (D-RW25); only then opened in FleetPal by `fleetpal.open_work_order`.
 *
 * The table and its two writers are migration 0737 (`repair_work_orders`, `draft_repair_work_order`,
 * `act_on_repair_work_order`); this file is what the API and the screen say about one, in their words. Every
 * move names the version the screen saw: a stale screen is told `conflict`, never silently overwrites.
 *
 * A job line's component is FleetPal's opaque VMRS component id — never the TMC words, which are licensed and
 * never stored (`modules/fleetpal/vmrs.ts`, D-FP8).
 */

export const REPAIR_WORK_ORDER_STATUSES = [
  "draft",
  "awaiting_approval",
  "approved",
  "in_fleetpal",
  "completed",
  "rejected",
  "cancelled",
] as const;
export type RepairWorkOrderStatus = (typeof REPAIR_WORK_ORDER_STATUSES)[number];

/** Still being worked: the list the API serves. Closed orders are history, read from the events. */
export const OPEN_REPAIR_WORK_ORDER_STATUSES = ["draft", "awaiting_approval", "approved", "in_fleetpal"] as const satisfies readonly RepairWorkOrderStatus[];

export const REPAIR_WORK_ORDER_SOURCES = ["bill", "case", "person"] as const;
export type RepairWorkOrderSource = (typeof REPAIR_WORK_ORDER_SOURCES)[number];

export const REPAIR_WORK_PLACES = ["vendor", "own_shop"] as const;
export type RepairWorkPlace = (typeof REPAIR_WORK_PLACES)[number];

/** 0737 `repair_wo_clean_lines`: at most 50 lines; description ≤ 500; component id ≤ 100. */
export const REPAIR_WORK_ORDER_MAX_LINES = 50;

const money = z
  .number()
  .nonnegative("An amount is not negative")
  .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, "Dollars and cents only");

export const repairJobLineSchema = z
  .object({
    /** FleetPal's VMRS component id; null while a worker's pick missed (D-RW10). Submitting needs it. */
    componentFleetpalId: z.string().trim().min(1).max(100).nullable(),
    description: z.string().trim().min(1, "Every line says what the repair is").max(500),
    amount: money.nullable(),
  })
  .strict();
export type RepairJobLine = z.infer<typeof repairJobLineSchema>;

export const repairWorkOrderBillSchema = z
  .object({
    invoiceNumber: z.string().trim().min(1).max(100),
    invoiceDate: z.iso.date(),
    amount: money,
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    documentSourceId: recordId(),
  })
  .strict();
export type RepairWorkOrderBill = z.infer<typeof repairWorkOrderBillSchema>;

/** A unit: a truck (`vehicles.id`) or a trailer (`trailers.id`). */
export const repairUnitSchema = z.object({ kind: z.enum(["truck", "trailer"]), id: recordId() }).strict();
export type RepairUnit = z.infer<typeof repairUnitSchema>;

/**
 * What `draftRepairWorkOrder` takes (lanes B and R, and later a person's form). `submit: true` lands the order
 * in `awaiting_approval`, which needs a whole order: a place, at least one line, every line's component, and
 * an estimate or a bill.
 */
export const repairWorkOrderDraftSchema = z
  .object({
    unit: repairUnitSchema,
    workPlace: z.enum(REPAIR_WORK_PLACES).nullable().default(null),
    /** `fleetpal_vendor_locations.fleetpal_id` when `workPlace` is `vendor`; checked against the org's repair stores. */
    fleetpalVendorLocationId: z.string().trim().min(1).max(100).nullable().default(null),
    jobLines: z.array(repairJobLineSchema).max(REPAIR_WORK_ORDER_MAX_LINES).default([]),
    estimate: money.nullable().default(null),
    source: z.enum(REPAIR_WORK_ORDER_SOURCES),
    breakdownId: recordId().nullable().default(null),
    bill: repairWorkOrderBillSchema.nullable().default(null),
    submit: z.boolean().default(false),
  })
  .strict();
export type RepairWorkOrderDraftInput = z.input<typeof repairWorkOrderDraftSchema>;
export type RepairWorkOrderDraft = z.output<typeof repairWorkOrderDraftSchema>;

/** `PATCH /api/maintenance/repair-work-orders/:id` — only the keys sent change. */
export const repairWorkOrderEditSchema = z
  .object({
    version: z.number().int().min(1),
    workPlace: z.enum(REPAIR_WORK_PLACES).nullable().optional(),
    fleetpalVendorLocationId: z.string().trim().min(1).max(100).nullable().optional(),
    jobLines: z.array(repairJobLineSchema).max(REPAIR_WORK_ORDER_MAX_LINES).optional(),
    estimate: money.nullable().optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change");
export type RepairWorkOrderEdit = z.infer<typeof repairWorkOrderEditSchema>;

export const repairWorkOrderApproveSchema = z.object({ version: z.number().int().min(1) }).strict();
export type RepairWorkOrderApprove = z.infer<typeof repairWorkOrderApproveSchema>;

export const repairWorkOrderRejectSchema = z
  .object({ version: z.number().int().min(1), reason: z.string().trim().min(1, "Say why it is rejected").max(500) })
  .strict();
export type RepairWorkOrderReject = z.infer<typeof repairWorkOrderRejectSchema>;

/** FleetPal ids `fleetpal.open_work_order` records back (lane F). Each is written once; a different one is refused. */
export interface RepairFleetpalIds {
  workOrderId?: string;
  purchaseOrderId?: string;
  invoiceId?: string;
  /** FleetPal job id per job line, keyed by the line's index. */
  jobIds?: Record<number, string>;
}

export interface RepairVendorPlaceDto {
  fleetpalId: string;
  name: string | null;
  vendorName: string | null;
  city: string | null;
  state: string | null;
}

export interface RepairWorkOrderDto {
  id: string;
  status: RepairWorkOrderStatus;
  version: number;
  unit: { kind: "truck" | "trailer"; id: string; number: string | null };
  workPlace: RepairWorkPlace | null;
  /** The store, when `workPlace` is `vendor` and it is one of the org's repair stores. */
  vendorPlace: RepairVendorPlaceDto | null;
  fleetpalVendorLocationId: string | null;
  jobLines: RepairJobLine[];
  estimate: number | null;
  approvedAmount: number | null;
  bill: { invoiceNumber: string; invoiceDate: string; amount: number } | null;
  source: RepairWorkOrderSource;
  breakdownId: string | null;
  draftedBy: { kind: "run" | "user"; name: string | null };
  approvedAt: string | null;
  approvedBy: string | null;
  fleetpalWorkOrderId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RepairWorkOrderListResponse {
  orders: RepairWorkOrderDto[];
}

/**
 * The figure an approver is asked to approve: the larger of the estimate and the bill (0737 sets
 * `approved_amount = greatest(estimate, bill_amount)` on approval). Null when neither is known.
 */
export function repairWorkOrderAskedAmount(o: Pick<RepairWorkOrderDto, "estimate" | "bill">): number | null {
  const figures = [o.estimate, o.bill?.amount ?? null].filter((n): n is number => n != null);
  return figures.length ? Math.max(...figures) : null;
}
