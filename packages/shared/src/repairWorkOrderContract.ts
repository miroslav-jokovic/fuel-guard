import { z } from "zod";
import { recordId } from "./recordId.js";
import type { OpsRunState } from "./ops/runState.js";
import type { OpsRunTimeline } from "./ops/runTimeline.js";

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

/**
 * FleetPal's three required work-order fields (D-RW33, migration 0742). The value sets are FleetPal's live-spec
 * enums word for word — `WorkOrderPriorityEnum` and `RepairPriorityClassEnum`, read 2026-12-08 from
 * openapi.fleetpal.io/v1/openapi.json and quoted in 0742's header, whose CHECKs hold the same lists. All three may
 * be empty on a draft; approving is refused while any is (0742 `repair_wo_assert_fleetpal_fields`). A drafter
 * may propose them but never defaults them: the approver confirms.
 */
export const REPAIR_WORK_ORDER_PRIORITIES = ["HIGH", "MEDIUM", "LOW"] as const;
export type RepairWorkOrderPriority = (typeof REPAIR_WORK_ORDER_PRIORITIES)[number];
export const REPAIR_PRIORITY_CLASSES = ["SCHEDULED", "NON_SCHEDULED", "EMERGENCY"] as const;
export type RepairPriorityClass = (typeof REPAIR_PRIORITY_CLASSES)[number];
/** When the work began, as an instant with its offset — 0742 refuses a bare date or a local time. */
const startedAt = z.iso.datetime({ offset: true });

/** The FleetPal fields an approval still lacks, in the order the drawer asks for them. Empty = approvable on them. */
export function repairWorkOrderMissingFleetpalFields(
  o: Pick<RepairWorkOrderDto, "priority" | "repairPriorityClass" | "started">,
): Array<"priority" | "repairPriorityClass" | "started"> {
  const missing: Array<"priority" | "repairPriorityClass" | "started"> = [];
  if (!o.priority) missing.push("priority");
  if (!o.repairPriorityClass) missing.push("repairPriorityClass");
  if (!o.started) missing.push("started");
  return missing;
}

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
    /** Proposals only (D-RW33): a breakdown proposes `EMERGENCY`; a bill `NON_SCHEDULED` only if it says so. */
    priority: z.enum(REPAIR_WORK_ORDER_PRIORITIES).nullable().default(null),
    repairPriorityClass: z.enum(REPAIR_PRIORITY_CLASSES).nullable().default(null),
    started: startedAt.nullable().default(null),
    /**
     * The FleetPal work order and purchase order this order is for, when FleetPal already holds them (0752, D-RW52): a
     * bill exactly matched to a work order the office opened. Stored at draft; one live 360 order per FleetPal work
     * order (a second is refused `duplicate`). Lane F then reuses that work order and never creates one.
     */
    fleetpalWorkOrderId: z.string().trim().min(1).max(100).nullable().default(null),
    fleetpalPurchaseOrderId: z.string().trim().min(1).max(100).nullable().default(null),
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
    priority: z.enum(REPAIR_WORK_ORDER_PRIORITIES).nullable().optional(),
    repairPriorityClass: z.enum(REPAIR_PRIORITY_CLASSES).nullable().optional(),
    started: startedAt.nullable().optional(),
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

/**
 * Audit W#7 (MAIN's rulings 2026-12-09): an approver finishes or closes what a worker left as a draft, and leaves a
 * note on any open order — 0737's `submitted`, `cancelled` and `note` acts, which had no route. Submitting asks for a
 * whole order (0737 `repair_wo_assert_whole`); cancelling needs no reason (0737) but keeps one when given.
 */
export const repairWorkOrderSubmitSchema = repairWorkOrderApproveSchema;
export type RepairWorkOrderSubmit = z.infer<typeof repairWorkOrderSubmitSchema>;

export const repairWorkOrderCancelSchema = z
  .object({ version: z.number().int().min(1), reason: z.string().trim().min(1).max(500).optional() })
  .strict();
export type RepairWorkOrderCancel = z.infer<typeof repairWorkOrderCancelSchema>;

export const repairWorkOrderNoteSchema = z
  .object({ version: z.number().int().min(1), note: z.string().trim().min(1, "Write the note").max(1000) })
  .strict();
export type RepairWorkOrderNote = z.infer<typeof repairWorkOrderNoteSchema>;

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
  /** The bill as printed, its file's SHA-256 and its document-reading source (`document_sources`) — lane F sends that file. */
  bill: { invoiceNumber: string; invoiceDate: string; amount: number; sha256: string; documentSourceId: string } | null;
  priority: RepairWorkOrderPriority | null;
  repairPriorityClass: RepairPriorityClass | null;
  /** ISO instant the work began. */
  started: string | null;
  source: RepairWorkOrderSource;
  breakdownId: string | null;
  draftedBy: { kind: "run" | "user"; name: string | null };
  approvedAt: string | null;
  approvedBy: string | null;
  fleetpalWorkOrderId: string | null;
  /**
   * The newest `repair_work_orders` run on an `approved` or `in_fleetpal` order (D-RW66), null on any other order or
   * when none has started. A run that ended without carrying the order puts it under "Stuck — not in FleetPal".
   */
  fleetpalRun: RepairWorkOrderRunDto | null;
  createdAt: string;
  updatedAt: string;
}

/** One order's newest worker run, as ops' `readLatestRunsBySubject` reads it (D-RW66). */
export interface RepairWorkOrderRunDto {
  runId: string;
  state: OpsRunState;
  /** Why it ended `held`, `failed` or `cancelled`; null while open or once resolved. */
  reason: string | null;
  updatedAt: string;
}

/**
 * The run states that leave an order the worker was to carry to FleetPal NOT carried (D-RW66): it gave up (`held`), it
 * broke (`failed`), or a switch or a person stopped it (`cancelled`). An open run is still working; a `resolved` one
 * carried it.
 */
export const REPAIR_WORK_ORDER_STUCK_RUN_STATES: readonly OpsRunState[] = ["held", "failed", "cancelled"];
export const isRepairWorkOrderStuck = (o: Pick<RepairWorkOrderDto, "status" | "fleetpalRun">): boolean =>
  (o.status === "approved" || o.status === "in_fleetpal") && !!o.fleetpalRun && REPAIR_WORK_ORDER_STUCK_RUN_STATES.includes(o.fleetpalRun.state);

/** `GET /api/maintenance/repair-work-orders/:id/run` — that order's own newest run, read-only (D-RW66 (c)). */
export interface RepairWorkOrderRunResponse {
  timeline: OpsRunTimeline;
  /** The playbook's own words for its holds (`repairWorkOrdersPlaybook.holdLabels`). */
  holdLabels: Record<string, string>;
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

/**
 * What a draft still lacks before it can be submitted for approval — 0737's `repair_wo_assert_whole`, check for check,
 * in the order it checks them. Empty = whole, and `submitted` will not refuse it RW004 (audit W#7, MAIN's answer Q6 of
 * 2026-12-10: the "Needs details" group names what is missing). `components` counts the lines without a VMRS component:
 * that is almost always why a worker's draft stops here (lane B's pick missed, D-RW10), and 360 cannot choose one yet
 * (lane F's live `searchComponents`, never stored, D-FP8), so the screen says how many and does not pretend it can.
 */
export type RepairWorkOrderGap = { kind: "place" } | { kind: "jobLines" } | { kind: "components"; lines: number } | { kind: "amount" };
export function repairWorkOrderGaps(
  o: Pick<RepairWorkOrderDto, "workPlace" | "jobLines" | "estimate" | "bill">,
): RepairWorkOrderGap[] {
  const gaps: RepairWorkOrderGap[] = [];
  if (!o.workPlace) gaps.push({ kind: "place" });
  if (o.jobLines.length === 0) gaps.push({ kind: "jobLines" });
  const without = o.jobLines.filter((l) => !l.componentFleetpalId).length;
  if (without > 0) gaps.push({ kind: "components", lines: without });
  if (o.estimate == null && o.bill == null) gaps.push({ kind: "amount" });
  return gaps;
}

/**
 * `GET /api/maintenance/repair-work-orders/stores?q=` — the store picker of a draft's "Where" (W#7). The account holds
 * ~2,740 repair stores (2026-11-30), too many to send a picker whole, so the API searches them: every word of `q`
 * must appear in the store's name, its vendor's name, its city or its state. Archived stores are left out (a new
 * repair is never sent to one; `checkRepairStore` refuses it).
 */
export const REPAIR_STORE_SEARCH_LIMIT = 20;
export const repairStoreSearchQuerySchema = z.object({ q: z.string().trim().min(2, "Type at least two letters").max(100) });
export interface RepairStoreSearchResponse {
  stores: RepairVendorPlaceDto[];
}

/**
 * `GET /api/maintenance/repair-work-orders/can-wait` — "Can wait — FleetPal issue" on Open work orders (REPAIR-WORKER-
 * PLAN D-RW56): the FleetPal issues the road worker proposed on a breakdown that can wait for the shop, which a person
 * approves before lane F's executor writes one to FleetPal (D-RW55). Read from roadrepair's own reader
 * (`readProposedBreakdownIssues`, 0753's rule read back), never restated here. The words are exactly what FleetPal
 * will get (R#5); `component` is FleetPal's VMRS component id, shown as the id: 360 reads no component names until lane
 * F's `searchComponents` lands (the same wait as the draft's component picker, W#6).
 * `POST …/can-wait/:breakdownId/approve` names the case's version the person saw (0753 locks it; BD002 otherwise).
 */
export const REPAIR_ISSUE_PRIORITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;
export interface RepairCanWaitIssueDto {
  breakdownId: string;
  version: number;
  unit: RepairWorkOrderDto["unit"];
  name: string;
  description: string;
  /** 0753 keeps it to `REPAIR_ISSUE_PRIORITIES`; a string here so an older row still reads. */
  priority: string;
  component: string;
  proposedAt: string;
}
export interface RepairCanWaitListResponse {
  issues: RepairCanWaitIssueDto[];
}
export const repairCanWaitApproveSchema = repairWorkOrderApproveSchema;
export type RepairCanWaitApprove = RepairWorkOrderApprove;
