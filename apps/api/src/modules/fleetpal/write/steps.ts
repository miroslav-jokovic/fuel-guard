import type { SupabaseClient } from "@supabase/supabase-js";
import {
  fleetpalInvoiceCreateSchema,
  fleetpalIssueCreateSchema,
  fleetpalIssueMarker,
  fleetpalIssueSchema,
  fleetpalJobCreateSchema,
  fleetpalJobMarker,
  fleetpalJobSchema,
  fleetpalPoInvoiceSchema,
  fleetpalPurchaseOrderSchema,
  fleetpalWorkOrderCreateSchema,
  fleetpalWorkOrderMarker,
  fleetpalWorkOrderSchema,
} from "@silvicom/shared";
import { stopOfRead, stopOfWrite, WriteStop } from "./outcome.js";
import type { BillFilePort, FleetpalIdsToRecord, FleetpalWriter, RepairOrderForFleetpal, RepairOrderPort } from "./ports.js";
import { fleetpalShopOf, fleetpalUnitOf } from "./targets.js";

/**
 * The steps of one repair's FleetPal paperwork (REPAIR-WORKER-PLAN D-RW8, D-RW24; RW-F1). Each step:
 *   1. returns at once when the order already records its id (a resumed run does nothing twice);
 *   2. LOOKS UP the row by what only we would have written — FleetPal accepts no idempotency key (M16);
 *   3. creates it only when the look-up found nothing, ONCE, never retried (`client.ts`);
 *   4. records the id on the 360 order before the next step starts, so a run that dies between two steps leaves
 *      an order that says exactly how far it got.
 * A look-up that finds MORE than one of ours is never resolved by choosing: it stops with `*_ambiguous`.
 *
 * ⚠ RW-F0 items the code does not guess (only a real call can tell):
 *   • whether `updated_after` returns a row created a moment ago — the work-order look-up asks from an hour
 *     before approval, and an unseen row would be created again; F0 checks this before any switch goes on;
 *   • whether a work order with `vendor_location` raises its WORK_ORDER purchase order on create (the spec says it
 *     does) — none found is `no_work_order_po`, a stop, never a POST (the spec refuses that type on
 *     `POST /v1/purchase-orders`).
 */

export interface WriteRun {
  admin: SupabaseClient;
  orgId: string;
  fleetpal: FleetpalWriter;
  orders: RepairOrderPort;
  billFiles: BillFilePort;
  now: Date;
  order: RepairOrderForFleetpal;
  /** The ops run this action belongs to: who 0737 records as having recorded the ids. */
  runId: string;
  /** The writes this run has sent, by step — what turns a later stop into "unconfirmed". */
  wrote: string[];
  ids: FleetpalIdsToRecord & { issueId?: string };
}

/** How far before approval the work-order look-up reads (`updated_after` is exclusive; clocks are not ours). */
export const LOOKUP_LEAD_MS = 60 * 60_000;

async function lookup<T>(run: WriteRun, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    throw stopOfRead(e, run.now);
  }
}

async function create<T>(run: WriteRun, step: string, call: () => Promise<T>): Promise<T> {
  // Counted BEFORE the call: a request that left and never answered may have landed.
  run.wrote.push(step);
  try {
    return await call();
  } catch (e) {
    const stop = stopOfWrite(e, run.now);
    // A refusal (400/401/403/404/429) is the vendor saying it did NOT act on this request.
    if (stop instanceof WriteStop) run.wrote.pop();
    throw stop;
  }
}

async function record(run: WriteRun, ids: FleetpalIdsToRecord): Promise<void> {
  const answer = await run.orders.recordFleetpalIds(run.orgId, run.runId, run.order.id, ids);
  if ("refused" in answer) throw new Error(`order_record_refused: ${answer.code}: ${answer.message}`);
  const jobs = Object.fromEntries(Object.entries(ids.jobIds ?? {}).map(([k, v]) => [String(k), v]));
  run.order = {
    ...run.order,
    fleetpal: {
      workOrderId: run.order.fleetpal.workOrderId ?? ids.workOrderId ?? null,
      purchaseOrderId: run.order.fleetpal.purchaseOrderId ?? ids.purchaseOrderId ?? null,
      invoiceId: run.order.fleetpal.invoiceId ?? ids.invoiceId ?? null,
      jobIds: { ...run.order.fleetpal.jobIds, ...jobs },
    },
  };
  run.ids = { ...run.ids, ...ids, ...(ids.jobIds ? { jobIds: { ...(run.ids.jobIds ?? {}), ...ids.jobIds } } : {}) };
}

const one = <T>(rows: T[], what: string): T | null => {
  if (rows.length > 1) throw new WriteStop(`${what}_ambiguous: ${rows.length} found`);
  return rows[0] ?? null;
};

/** The order's own words for the work, for a human reading FleetPal. */
const summaryOf = (order: RepairOrderForFleetpal): string => order.jobLines.map((l) => l.description.trim()).filter(Boolean).join("; ");

export async function ensureWorkOrder(run: WriteRun): Promise<string> {
  const known = run.order.fleetpal.workOrderId;
  if (known) return known;
  const order = run.order;
  if (!order.priority) throw new WriteStop("order_missing_priority");
  if (!order.repairPriorityClass) throw new WriteStop("order_missing_repair_priority_class");
  if (!order.startedAt) throw new WriteStop("order_missing_started_at");
  if (!order.approvedAt) throw new WriteStop("order_missing_approved_at");
  if (order.workPlace === null) throw new WriteStop("order_missing_work_place");
  if (order.workPlace === "vendor" && !order.vendorLocationId) throw new WriteStop("order_missing_vendor_location");
  const unit = await fleetpalUnitOf(run.admin, run.orgId, order);
  const shop = await fleetpalShopOf(run.admin, run.orgId);
  const marker = fleetpalWorkOrderMarker(order.id);

  const since = new Date(new Date(order.approvedAt).getTime() - LOOKUP_LEAD_MS).toISOString();
  const found = one(
    (await lookup(run, () => run.fleetpal.walk("/v1/work-orders/", fleetpalWorkOrderSchema, { unit, updated_after: since })))
      .filter((w) => w.description.includes(marker)),
    "work_order",
  );
  const id = found
    ? found.id
    : (
        await create(run, "work_order", () =>
          run.fleetpal.send(
            "POST",
            "/v1/work-orders/",
            fleetpalWorkOrderCreateSchema.parse({
              unit,
              status: "OPEN",
              shop,
              started: order.startedAt,
              priority: order.priority,
              repair_priority_class: order.repairPriorityClass,
              description: `${summaryOf(order)} ${marker}`.trim(),
              ...(order.workPlace === "vendor" ? { vendor_location: order.vendorLocationId } : {}),
            }),
            fleetpalWorkOrderSchema,
          ),
        )
      ).id;
  await record(run, { workOrderId: id });
  return id;
}

/** One job line (D-RW10: its component is FleetPal's VMRS id from the approved order, never free text). */
export async function ensureJob(run: WriteRun, lineIndex: number, existing?: ReadonlyArray<{ id: string; description: string }>): Promise<string> {
  const known = run.order.fleetpal.jobIds[String(lineIndex)];
  if (known) return known;
  const line = run.order.jobLines[lineIndex];
  if (!line) throw new WriteStop(`job_line_missing: line ${lineIndex + 1}`);
  if (!line.componentFleetpalId) throw new WriteStop(`job_line_component_missing: line ${lineIndex + 1}`);
  const name = line.description.trim().slice(0, 150);
  if (!name) throw new WriteStop(`job_line_description_missing: line ${lineIndex + 1}`);
  const workOrder = run.order.fleetpal.workOrderId;
  if (!workOrder) throw new WriteStop("no_fleetpal_work_order_yet");
  const marker = fleetpalJobMarker(lineIndex);
  const jobs = existing ?? (await lookup(run, () => run.fleetpal.walk("/v1/jobs/", fleetpalJobSchema, { work_order: workOrder })));
  const found = one(jobs.filter((j) => j.description.includes(marker)), `job_line_${lineIndex + 1}`);
  const id = found
    ? found.id
    : (
        await create(run, `job_line_${lineIndex + 1}`, () =>
          run.fleetpal.send(
            "POST",
            "/v1/jobs/",
            fleetpalJobCreateSchema.parse({ work_order: workOrder, name, description: `${line.description.trim()} ${marker}`, component: line.componentFleetpalId }),
            fleetpalJobSchema,
          ),
        )
      ).id;
  await record(run, { jobIds: { [lineIndex]: id } });
  return id;
}

export async function ensureJobs(run: WriteRun): Promise<void> {
  const missing = run.order.jobLines.map((_, i) => i).filter((i) => !run.order.fleetpal.jobIds[String(i)]);
  if (missing.length === 0) return;
  const workOrder = run.order.fleetpal.workOrderId;
  if (!workOrder) throw new WriteStop("no_fleetpal_work_order_yet");
  // One look-up for every line, not one per line.
  const jobs = await lookup(run, () => run.fleetpal.walk("/v1/jobs/", fleetpalJobSchema, { work_order: workOrder }));
  for (const i of missing) await ensureJob(run, i, jobs);
}

/**
 * The WORK_ORDER purchase order FleetPal raised for the work order's store (see the contract's header: we never
 * POST one). An own-shop repair has none and needs none.
 */
export async function ensurePurchaseOrder(run: WriteRun): Promise<string | null> {
  if (run.order.workPlace !== "vendor") return null;
  const known = run.order.fleetpal.purchaseOrderId;
  if (known) return known;
  const workOrder = run.order.fleetpal.workOrderId;
  if (!workOrder) throw new WriteStop("no_fleetpal_work_order_yet");
  const found = one(
    await lookup(run, () => run.fleetpal.walk("/v1/purchase-orders/", fleetpalPurchaseOrderSchema, { work_order: workOrder, type: "WORK_ORDER" })),
    "purchase_order",
  );
  if (!found) throw new WriteStop("no_work_order_po: FleetPal raised no WORK_ORDER purchase order for this work order (RW-F0 item)");
  await record(run, { purchaseOrderId: found.id });
  return found.id;
}

/**
 * The bill's invoice on that purchase order. FleetPal refuses an invoice number that repeats at the same store,
 * and a timed-out create may have landed — so the number is looked up on the order first, byte-exact as the bill
 * prints it (D-FP16), and one already there SETTLES as the duplicate it is.
 */
export async function ensureInvoice(run: WriteRun): Promise<string | null> {
  const bill = run.order.bill;
  if (!bill) return null;
  if (run.order.workPlace !== "vendor") throw new WriteStop("bill_on_own_shop_order: a vendor bill needs a vendor work order");
  const known = run.order.fleetpal.invoiceId;
  if (known) return known;
  const po = run.order.fleetpal.purchaseOrderId;
  if (!po) throw new WriteStop("no_purchase_order_yet");
  const found = one(
    (await lookup(run, () => run.fleetpal.walk("/v1/purchase-order-invoices/", fleetpalPoInvoiceSchema, { purchase_order: po, number: bill.invoiceNumber })))
      .filter((inv) => inv.number === bill.invoiceNumber),
    "invoice",
  );
  const id = found
    ? found.id
    : (
        await create(run, "invoice", () =>
          run.fleetpal.send(
            "POST",
            "/v1/purchase-order-invoices/",
            fleetpalInvoiceCreateSchema.parse({ purchase_order: po, number: bill.invoiceNumber, date: bill.invoiceDate, amount: bill.amount }),
            fleetpalPoInvoiceSchema,
          ),
        )
      ).id;
  await record(run, { invoiceId: id });
  return id;
}

/** The file name we attach under — how a later run recognises our own attachment. */
export const billFileName = (sha256: string, contentType: string): string =>
  `bill-${sha256.slice(0, 16)}${contentType === "application/pdf" ? ".pdf" : contentType.startsWith("image/") ? `.${contentType.slice(6)}` : ""}`;

export async function ensureAttachment(run: WriteRun): Promise<void> {
  const bill = run.order.bill;
  if (!bill) return;
  const invoice = run.order.fleetpal.invoiceId;
  if (!invoice) throw new WriteStop("no_invoice_yet");
  const file = await run.billFiles.read(run.orgId, bill.documentSourceId);
  if (!file) throw new WriteStop("bill_file_missing");
  const name = billFileName(bill.sha256, file.contentType);
  const current = await lookup(run, () => run.fleetpal.get(`/v1/purchase-order-invoices/${invoice}/`, fleetpalPoInvoiceSchema));
  if ((current.attachments ?? []).some((a) => a.filename === name)) return;
  await create(run, "attachment", () =>
    run.fleetpal.upload(`/v1/purchase-order-invoices/${invoice}/attachments/`, { ...file, filename: name }, fleetpalPoInvoiceSchema),
  );
}

/**
 * A bill means the work is done, so its work order is completed (plan M2: 379 of 398 outside work orders were
 * completed within an hour of being typed in). `completed` is left to FleetPal's default — "Defaults to now on
 * complete" (`WorkOrderFinishRequest`) — which is when a person does it today. Not for a case's order: that
 * truck is still in the shop.
 */
export async function ensureCompleted(run: WriteRun): Promise<void> {
  if (!run.order.bill) return;
  const workOrder = run.order.fleetpal.workOrderId;
  if (!workOrder) throw new WriteStop("no_fleetpal_work_order_yet");
  const current = await lookup(run, () => run.fleetpal.get(`/v1/work-orders/${workOrder}/`, fleetpalWorkOrderSchema));
  if (current.status === "COMPLETED" || current.status === "CLOSED") return;
  if (current.status !== "OPEN") throw new WriteStop(`work_order_not_open: FleetPal says ${current.status}`);
  await create(run, "complete", () => run.fleetpal.send("POST", `/v1/work-orders/${workOrder}/complete/`, {}, fleetpalWorkOrderSchema));
}

/**
 * A FleetPal issue for the order's unit (D-RW9 `can_wait`). Its priority is the order's (FleetPal's work-order
 * priorities are a subset of its issue priorities), its component and name the first job line's. The issue id is
 * returned, not recorded: 0737 has no column for it.
 */
export async function ensureIssue(run: WriteRun): Promise<string> {
  const order = run.order;
  const line = order.jobLines[0];
  if (!line?.componentFleetpalId) throw new WriteStop("job_line_component_missing: line 1");
  const name = line.description.trim().slice(0, 150);
  if (!name) throw new WriteStop("job_line_description_missing: line 1");
  if (!order.priority) throw new WriteStop("order_missing_priority");
  const unit = await fleetpalUnitOf(run.admin, run.orgId, order);
  const marker = fleetpalIssueMarker(order.id);
  const found = one(
    (await lookup(run, () => run.fleetpal.walk("/v1/issues/", fleetpalIssueSchema, { unit }))).filter((i) => i.description.includes(marker)),
    "issue",
  );
  const id = found
    ? found.id
    : (
        await create(run, "issue", () =>
          run.fleetpal.send(
            "POST",
            "/v1/issues/",
            fleetpalIssueCreateSchema.parse({ unit, name, description: `${summaryOf(order)} ${marker}`.trim(), priority: order.priority, component: line.componentFleetpalId }),
            fleetpalIssueSchema,
          ),
        )
      ).id;
  run.ids = { ...run.ids, issueId: id };
  return id;
}
