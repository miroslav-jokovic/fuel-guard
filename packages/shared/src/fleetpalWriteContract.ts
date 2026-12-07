import { z } from "zod";
import { FLEETPAL_ISSUE_PRIORITIES, FLEETPAL_REPAIR_PRIORITY_CLASSES, FLEETPAL_WORK_ORDER_PRIORITIES } from "./fleetpal/primitives.js";

/**
 * What 360 sends to FleetPal (REPAIR-WORKER-PLAN D-RW8, D-RW24; RW-F1), built from the vendor's live document
 * (`GET https://openapi.fleetpal.io/v1/openapi.json`, 174 paths, read 2026-12-07). The read side's contracts are
 * `./fleetpal/*`; this file is only the write side, and every field below is one the spec declares writable on
 * that request schema — none is invented, and the step log cites each one
 * (`docs/plans/architecture/orchestrator-log/2026-12-07-RW-F1-fleetpal-executors.md`).
 *
 * ── ⚠ NOTHING HERE IS SENT YET ─────────────────────────────────────────────────────────────────
 * No FleetPal write leaves 360 until FleetPal grants the key write access (RB1), a test unit exists (RB8), and the
 * owner has seen each request (RW-F0, Q-RW3). What only a real call can tell — the error shape of a refused role,
 * whether `updated_after` sees a new row at once — is RW-F0's to record, and this contract is corrected from it.
 *
 * ── ⚠ A VENDOR WORK ORDER'S PURCHASE ORDER IS NOT CREATED BY US ───────────────────────────────
 * The spec: `PurchaseOrderRequest.type` — "Only `STANDARD` and `CREDIT` orders are raised here; vendor work order
 * POs follow their work order", and `WorkOrderRequest.vendor_location` — "Send the work to this vendor location:
 * raises a WORK_ORDER purchase order". So for an outside repair FleetPal raises the order when the work order names
 * the store, and `fleetpal.create_purchase_order` FINDS that order (`GET /v1/purchase-orders?work_order=&type=`)
 * and records it; it never POSTs one. Whether the raise happens on create is an RW-F0 item: until a real call shows
 * it, no order found is a stop with its reason, never a guess.
 */

/** The ops actions lane F's executors answer (D-RW8). `fleetpal.open_work_order` is the composite D-RW24 enqueues. */
export const FLEETPAL_WRITE_ACTIONS = [
  "fleetpal.create_work_order",
  "fleetpal.create_job",
  "fleetpal.create_purchase_order",
  "fleetpal.create_invoice",
  "fleetpal.attach_invoice_file",
  "fleetpal.complete_work_order",
  "fleetpal.create_issue",
  "fleetpal.open_work_order",
] as const;
export type FleetpalWriteAction = (typeof FLEETPAL_WRITE_ACTIONS)[number];

/**
 * Every action's request names the APPROVED 360 work order it writes for, and nothing else the executor could
 * write from: the FleetPal fields are read from that order, which is what a person approved (D-RW24). A request
 * carrying its own amount or unit would be a second, unapproved source of the same facts. `lineIndex` picks one
 * job line for `fleetpal.create_job`.
 */
export const fleetpalWriteRequestSchema = z.strictObject({
  repairWorkOrderId: z.uuid(),
  lineIndex: z.number().int().min(0).max(99).optional(),
});
export type FleetpalWriteRequest = z.infer<typeof fleetpalWriteRequestSchema>;

/** `POST /v1/work-orders` — `WorkOrderRequest`, required `unit, status, priority, repair_priority_class`. */
export const fleetpalWorkOrderCreateSchema = z.strictObject({
  unit: z.string().min(1),
  // "A new work order starts `OPEN` (needs `shop` and `started`) or `PENDING`". We open it: the work was approved.
  status: z.literal("OPEN"),
  shop: z.string().min(1),
  started: z.string().min(1),
  priority: z.enum(FLEETPAL_WORK_ORDER_PRIORITIES),
  repair_priority_class: z.enum(FLEETPAL_REPAIR_PRIORITY_CLASSES),
  description: z.string(),
  // "Send the work to this vendor location … raises a WORK_ORDER purchase order. Not for a PENDING work order."
  vendor_location: z.string().min(1).optional(),
});
export type FleetpalWorkOrderCreate = z.infer<typeof fleetpalWorkOrderCreateSchema>;

/** `POST /v1/jobs` — `JobRequest`, required `work_order, name, component`; `name` max 150. */
export const fleetpalJobCreateSchema = z.strictObject({
  work_order: z.string().min(1),
  name: z.string().min(1).max(150),
  description: z.string(),
  component: z.string().min(1),
});
export type FleetpalJobCreate = z.infer<typeof fleetpalJobCreateSchema>;

/**
 * `POST /v1/purchase-order-invoices` — `POInvoiceRequest`, required `purchase_order, number, date, amount`.
 * `number` max 40, "Refused when it repeats one at the same vendor location, unless the company allows duplicate
 * invoice numbers" — so we look it up on the order first and a match settles as a duplicate (D-RW8).
 */
export const fleetpalInvoiceCreateSchema = z.strictObject({
  purchase_order: z.string().min(1),
  number: z.string().min(1).max(40),
  date: z.iso.date(),
  amount: z.number().nonnegative(),
});
export type FleetpalInvoiceCreate = z.infer<typeof fleetpalInvoiceCreateSchema>;

/** `POST /v1/work-orders/{id}/complete` — `WorkOrderFinishRequest`, nothing required; "Mark an OPEN work order's work done". */
export const fleetpalWorkOrderFinishSchema = z.strictObject({
  completed: z.string().min(1).optional(),
});
export type FleetpalWorkOrderFinish = z.infer<typeof fleetpalWorkOrderFinishSchema>;

/** `POST /v1/issues` — `IssueRequest`, required `unit, name, priority, component`; `name` max 150. */
export const fleetpalIssueCreateSchema = z.strictObject({
  unit: z.string().min(1),
  name: z.string().min(1).max(150),
  description: z.string(),
  priority: z.enum(FLEETPAL_ISSUE_PRIORITIES),
  component: z.string().min(1),
});
export type FleetpalIssueCreate = z.infer<typeof fleetpalIssueCreateSchema>;

/**
 * ── THE MARKERS: HOW A LOOK-UP RECOGNISES OUR OWN ROW ────────────────────────────────────────────
 * FleetPal accepts no idempotency key (no header parameter on any path, M16), so "did our timed-out create
 * land?" is answered by finding the row: a work order by unit + our marker in its description (D-RW8), a job by
 * work order + its line's marker. The marker is the 360 order's id — the one value that cannot collide with a
 * person's typing or with another 360 order — and the line number a person reads (1-based).
 */
export const fleetpalWorkOrderMarker = (repairWorkOrderId: string): string => `[360 ${repairWorkOrderId}]`;
export const fleetpalJobMarker = (lineIndex: number): string => `[360 line ${lineIndex + 1}]`;
export const fleetpalIssueMarker = (repairWorkOrderId: string): string => `[360 issue ${repairWorkOrderId}]`;
