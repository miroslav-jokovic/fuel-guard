import { z } from "zod";
import { defineAction, type ActionContract } from "./capabilities/action.js";
import { recordId } from "./recordId.js";
import type { RepairWorkOrderStatus } from "./repairWorkOrderContract.js";
import { APPROVE_WORK_ORDERS_PERMISSION } from "./rolePermissions.js";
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
 * the store, and the composite's purchase-order step FINDS that order (`GET /v1/purchase-orders?work_order=&type=`)
 * and records it; it never POSTs one. Whether the raise happens on create is an RW-F0 item: until a real call shows
 * it, no order found is a stop with its reason, never a guess.
 */

/**
 * The ops actions lane F's executors answer (D-RW8): the composite D-RW24 enqueues, and the breakdown case's issue
 * (D-RW55). Nothing else is an action (audit 2026-12-09 F#10, MAIN's ruling): the six single writes the composite is
 * made of — work order, job, purchase order, invoice, file, completion — are its internal steps
 * (`fleetpal/write/steps.ts`). An action name no contract declares and no playbook plans was an open door to a
 * second, partial path into FleetPal; a future planner of one FleetPal write plans `fleetpal.open_work_order` on a
 * 360 order, whose steps are each a no-op when done.
 */
export const FLEETPAL_WRITE_ACTIONS = ["fleetpal.open_work_order", "fleetpal.create_issue"] as const;
export type FleetpalWriteAction = (typeof FLEETPAL_WRITE_ACTIONS)[number];

/**
 * The actions written from a 360 repair work order. `fleetpal.create_issue` is not one (D-RW55): an issue is a
 * breakdown case's "can wait", written from the case (`fleetpalIssueRequestSchema`), and needs no work order (D-RW36).
 */
export const FLEETPAL_ORDER_WRITE_ACTIONS = FLEETPAL_WRITE_ACTIONS.filter(
  (a): a is Exclude<FleetpalWriteAction, "fleetpal.create_issue"> => a !== "fleetpal.create_issue",
);
export type FleetpalOrderWriteAction = (typeof FLEETPAL_ORDER_WRITE_ACTIONS)[number];

/**
 * Every action's request names the APPROVED 360 work order it writes for, and nothing else the executor could
 * write from: the FleetPal fields are read from that order, which is what a person approved (D-RW24). A request
 * carrying its own amount or unit would be a second, unapproved source of the same facts.
 *
 * `runId` is the ops run that planned the action — the playbook puts it in, as `followups.open_case`'s input does,
 * because the runner hands an executor the action, not its run (`OpsExecuteCall`). Lane W's `recordFleetpalIds`
 * records the FleetPal ids as that run (0737 requires a person or a run, and checks the run is this org's).
 *
 * `version` is the order's version when the run planned the action, as lane W's `repair_work_orders` playbook puts
 * it (`playbooks/repairWorkOrders/runtime.ts`: `{ repairWorkOrderId, version, runId }`). It is the approved version
 * the executor proves the order still stands at (D-RW32) and names on its result (D-RW41).
 */
export const fleetpalWriteRequestSchema = z.strictObject({
  repairWorkOrderId: recordId(),
  runId: recordId(),
  version: z.number().int().min(1),
});
export type FleetpalWriteRequest = z.infer<typeof fleetpalWriteRequestSchema>;

/**
 * `fleetpal.create_issue`'s request (D-RW55): the breakdown case it writes for, the run that planned it, and the case's
 * version at the plan — the same three facts `fleetpalWriteRequestSchema` carries for an order, and for the same
 * reasons. The issue's words, component, unit and priority are read from the case a person approved, never sent here.
 */
export const fleetpalIssueRequestSchema = z.strictObject({
  breakdownId: recordId(),
  runId: recordId(),
  version: z.number().int().min(1),
});
export type FleetpalIssueRequest = z.infer<typeof fleetpalIssueRequestSchema>;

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
/** An issue is the breakdown case's (D-RW55), so its marker is the case id. Nothing was ever sent with the old one. */
export const fleetpalIssueMarker = (breakdownId: string): string => `[360 breakdown ${breakdownId}]`;

/**
 * `fleetpal.open_work_order` in the capability registry (D-ORC13), planned by lane W's `repair_work_orders`
 * playbook (RW-W4) once a 360 order is approved. It is the one order action (D-RW24); its single writes are its
 * internal steps, never actions of their own (F#10).
 *
 * - `risk: money` — it enters a vendor invoice with its amount into FleetPal's payables (`POInvoiceRequest.amount`)
 *   and the spec offers no delete for one. `defineAction` then requires an approval, and `modeCeilingForRisk` caps
 *   it at `confirm`.
 * - `approval: record_approval` (D-RW32, D-RW41 — ORC-K7) — the 360 approval IS the confirmation: a person
 *   holding `maintenance.approve_work_orders` approves the order on Shop › Open work orders, the runner runs the
 *   action in `confirm` without a desk hold, the desk refuses to decide it, and the executor proves the approval
 *   before any FleetPal call (`fleetpal/write/approval.ts`). A desk confirm would be a second approval path that
 *   skips the permission (D-RW24).
 * - `timeoutMs: 120_000` — the registry's maximum (`ACTION_MAX_TIMEOUT_MS`): a full bill is about a dozen calls at
 *   15 s each at most (`WRITE_REQUEST_TIMEOUT_MS`), and each id is recorded as its step finishes, so a run cut
 *   off resumes from its look-ups.
 * - `sectionRequired: maintenance` — the section whose work it is.
 */
export const fleetpalOpenWorkOrderAction = defineAction({
  key: "fleetpal.open_work_order",
  module: "fleetpal",
  target: "fleetpal.work_order",
  intent: "open_work_order",
  input: fleetpalWriteRequestSchema,
  risk: "money",
  approval: "record_approval",
  recordApproval: { permission: APPROVE_WORK_ORDERS_PERMISSION, where: "Shop › Open work orders" },
  idempotency: "required",
  timeoutMs: 120_000,
  auditAction: "fleetpal.work_order_opened",
  sectionRequired: "maintenance",
});

/**
 * `fleetpal.create_issue` (D-RW36, D-RW55): a breakdown case a person decided "can wait" becomes a FleetPal issue on
 * the unit, planned by lane R's repairs worker (RW-R3).
 *
 * - `risk: irreversible` — the spec offers no delete for an issue (`/v1/issues/{id}`: get, put, patch; only
 *   `POST …/close`), so a wrong one stays on the unit's record; `modeCeilingForRisk` caps it at `confirm`.
 * - `approval: record_approval` (D-RW41) — the approval is the case's own, recorded by a person holding
 *   `maintenance.approve_work_orders`; the executor proves it (`fleetpal/write/issue.ts`) and the desk refuses to
 *   decide it. `where` is MAIN's ruling (D-RW55): Shop › Open work orders.
 * - `timeoutMs: 60_000` — a look-up and one create, 15 s each at most (`WRITE_REQUEST_TIMEOUT_MS`), with room.
 */
export const fleetpalCreateIssueAction = defineAction({
  key: "fleetpal.create_issue",
  module: "fleetpal",
  target: "fleetpal.issue",
  intent: "create_issue",
  input: fleetpalIssueRequestSchema,
  risk: "irreversible",
  approval: "record_approval",
  recordApproval: { permission: APPROVE_WORK_ORDERS_PERMISSION, where: "Shop › Open work orders" },
  idempotency: "required",
  timeoutMs: 60_000,
  auditAction: "fleetpal.issue_created",
  sectionRequired: "maintenance",
});

/**
 * ── WHAT FLEETPAL STILL LACKS FOR ONE 360 ORDER (D-RW63) ─────────────────────────────────────────
 * A `repair_work_orders` run is done only when FleetPal holds everything the order needs, never merely when a work
 * order id is on it (audit 2026-12-09, F#1/W#1: an office's work order stored at draft, a bill attached after the
 * work order was recorded, or a run stopped after its first step all read as "done" by the id alone, and their
 * bills never reached FleetPal). Lane W's playbook asks this list: empty = `fixed`, anything in it = plan
 * `fleetpal.open_work_order` again, whose steps are each a no-op when already done.
 *
 * It reads the 360 order's own record of each step, in the composite's order (`fleetpal/write/actions.ts`):
 *   - `work_order` — no FleetPal work order id recorded;
 *   - `job_line_<n>` — line n (1-based, as `fleetpalJobMarker` names it) has no FleetPal job id recorded;
 *   - `purchase_order` — a store's repair (`workPlace: "vendor"`) has no WORK_ORDER purchase order recorded; an
 *     own-shop repair has none and needs none;
 *   - for an order with a bill: `invoice` — no invoice id recorded; `bill_file` and `completion` — the order is not
 *     `completed`. 360 records no id for an attachment (FleetPal returns none; `POInvoice.attachments` is read-only),
 *     so the file counts as attached only once the order is completed: the composite attaches it BEFORE it
 *     completes, and records `completed` on the 360 order only after FleetPal has the completion.
 * A `completed` order lacks nothing. The list says nothing about `draft` / `rejected` / `cancelled`: whether such an
 * order belongs in FleetPal at all is the playbook's gate, not this list's.
 */
export type FleetpalMissingItem = "work_order" | `job_line_${number}` | "purchase_order" | "invoice" | "bill_file" | "completion";

/** The part of a 360 repair work order `fleetpalMissing` reads; lane W's reader fills it from 0737's columns. */
export interface FleetpalProgress {
  status: RepairWorkOrderStatus;
  workPlace: "vendor" | "own_shop" | null;
  jobLineCount: number;
  hasBill: boolean;
  fleetpal: {
    workOrderId: string | null;
    purchaseOrderId: string | null;
    invoiceId: string | null;
    /** 0737's `fleetpal_job_ids`, keyed by the job line's 0-based index. */
    jobIds: Readonly<Record<string, string>>;
  };
}

export function fleetpalMissing(order: FleetpalProgress): FleetpalMissingItem[] {
  if (order.status === "completed") return [];
  const f = order.fleetpal;
  const missing: FleetpalMissingItem[] = [];
  if (!f.workOrderId) missing.push("work_order");
  for (let i = 0; i < order.jobLineCount; i++) if (!f.jobIds[String(i)]) missing.push(`job_line_${i + 1}`);
  if (order.workPlace === "vendor" && !f.purchaseOrderId) missing.push("purchase_order");
  if (order.hasBill) {
    if (!f.invoiceId) missing.push("invoice");
    missing.push("bill_file", "completion");
  }
  return missing;
}

/** Spread into `ACTION_REGISTRY` (capabilities/index.ts) with one line. */
export function fleetpalWriteActions(): ActionContract[] {
  return [fleetpalOpenWorkOrderAction, fleetpalCreateIssueAction];
}
