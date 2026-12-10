import type { SupabaseClient } from "@supabase/supabase-js";
import {
  fleetpalInvoiceCreateSchema,
  fleetpalJobCreateSchema,
  fleetpalJobMarker,
  fleetpalJobSchema,
  fleetpalPoInvoiceSchema,
  fleetpalPurchaseOrderSchema,
  fleetpalWorkOrderCreateSchema,
  fleetpalWorkOrderMarker,
  fleetpalWorkOrderFinishSchema,
  fleetpalWorkOrderSchema,
} from "@silvicom/shared";
import { read360, stopOfRead, stopOfWrite, WriteStop } from "./outcome.js";
import { BILL_ON_OWN_SHOP, jobLineStop, officeWorkOrderStop, orderFieldsStop } from "./preflight.js";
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
  ids: FleetpalIdsToRecord;
}

/** How far before approval the work-order look-up reads (`updated_after` is exclusive; clocks are not ours). */
export const LOOKUP_LEAD_MS = 60 * 60_000;

export async function lookup<T>(run: Pick<WriteRun, "now">, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    throw stopOfRead(e, run.now);
  }
}

export async function create<T>(run: Pick<WriteRun, "now" | "wrote">, step: string, call: () => Promise<T>): Promise<T> {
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
      workOrderFromDraft: run.order.fleetpal.workOrderFromDraft,
    },
  };
  run.ids = { ...run.ids, ...ids, ...(ids.jobIds ? { jobIds: { ...(run.ids.jobIds ?? {}), ...ids.jobIds } } : {}) };
}

export const one = <T>(rows: T[], what: string): T | null => {
  if (rows.length > 1) throw new WriteStop(`${what}_ambiguous: ${rows.length} found`);
  return rows[0] ?? null;
};

/** The order's own words for the work, for a human reading FleetPal. */
const summaryOf = (order: RepairOrderForFleetpal): string => order.jobLines.map((l) => l.description.trim()).filter(Boolean).join("; ");

export async function ensureWorkOrder(run: WriteRun): Promise<string> {
  if (run.order.fleetpal.workOrderFromDraft) return checkOfficeWorkOrder(run, run.order.fleetpal.workOrderFromDraft);
  const known = run.order.fleetpal.workOrderId;
  if (known) return known;
  const order = run.order;
  const fields = orderFieldsStop(order);
  if (fields || !order.approvedAt) throw new WriteStop(fields ?? "order_missing_approved_at");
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
            "/v1/work-orders",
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
  const stop = jobLineStop(run.order, lineIndex);
  if (stop) throw new WriteStop(stop);
  const line = run.order.jobLines[lineIndex]!;
  const name = line.description.trim().slice(0, 150);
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
            "/v1/jobs",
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
  if (run.order.fleetpal.workOrderFromDraft) return claimOfficeJobs(run, missing);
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
  if (run.order.workPlace !== "vendor") throw new WriteStop(BILL_ON_OWN_SHOP);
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
            "/v1/purchase-order-invoices",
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
  const file = await read360("bill file", () => run.billFiles.read(run.orgId, bill.documentSourceId));
  if (!file) throw new WriteStop("bill_file_missing");
  const name = billFileName(bill.sha256, file.contentType);
  const current = await lookup(run, () => run.fleetpal.get(`/v1/purchase-order-invoices/${invoice}/`, fleetpalPoInvoiceSchema));
  if ((current.attachments ?? []).some((a) => a.filename === name)) return;
  await create(run, "attachment", () =>
    run.fleetpal.upload(`/v1/purchase-order-invoices/${invoice}/attachments`, { ...file, filename: name }, fleetpalPoInvoiceSchema),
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
  if (current.status === "COMPLETED" || current.status === "CLOSED") return recordCompleted(run);
  if (current.status !== "OPEN") throw new WriteStop(`work_order_not_open: FleetPal says ${current.status}`);
  // `WorkOrderFinishRequest` with nothing set: `completed` defaults to now, and no PM, defect or issue is reset or
  // closed (those are a person's to choose). Parsed like every other body, so the contract is what is sent (F#11).
  const finish = fleetpalWorkOrderFinishSchema.parse({});
  await create(run, "complete", () => run.fleetpal.send("POST", `/v1/work-orders/${workOrder}/complete`, finish, fleetpalWorkOrderSchema));
  await recordCompleted(run);
}

/**
 * Audit F#5 (D-RW63): once FleetPal holds the work order finished — by our POST just now, or already (a person
 * completed it, or our earlier run did and stopped before this line) — the 360 order is recorded `completed` as this
 * run. Without it `fleetpalMissing` never empties for a billed order (FleetPal returns no attachment id, so the file
 * and the completion are only provable by the order's own `completed`), and the order would stay planned for ever.
 * Lane W's door is a no-op on an order already `completed`. A refusal is handled as `record()`'s is: it throws, and
 * after a write that reads `unconfirmed`, so a person looks before the next run.
 */
async function recordCompleted(run: WriteRun): Promise<void> {
  const answer = await run.orders.recordCompleted(run.orgId, run.runId, run.order.id);
  if ("refused" in answer) throw new Error(`order_record_refused: ${answer.code}: ${answer.message}`);
  run.order = { ...run.order, status: "completed" };
}

/**
 * ── D-RW52: A WORK ORDER THE OFFICE OPENED IS REUSED, NEVER RE-CREATED ────────────────────────────────────────
 * Lane B's replay: 148 of 301 bills matched an open FleetPal work order on the same unit and store, every one right,
 * none with a 360 order behind it. Such a bill drafts a 360 order carrying that work order (0752), and the write then
 * types only what is missing — the purchase order's invoice, its file, the completion — onto the office's work order.
 *
 * The work order is read first and refused, before anything is sent, when it is no longer the one the draft named:
 * on another unit than the order's (`office_work_order_other_unit`), or `CANCELED`. Anything else the office has done
 * to it (completed it, closed it) is the later steps' to meet, as for our own.
 */
async function checkOfficeWorkOrder(run: WriteRun, officeId: string): Promise<string> {
  const mismatch = officeWorkOrderStop(run.order);
  if (mismatch) throw new WriteStop(mismatch);
  const recorded = run.order.fleetpal.workOrderId;
  const unit = await fleetpalUnitOf(run.admin, run.orgId, run.order);
  const wo = await lookup(run, () => run.fleetpal.get(`/v1/work-orders/${officeId}/`, fleetpalWorkOrderSchema));
  if (wo.unit !== unit) throw new WriteStop("office_work_order_other_unit: the office's work order is on another FleetPal unit than this order's");
  if (wo.status === "CANCELED") throw new WriteStop("office_work_order_canceled");
  if (!recorded) await record(run, { workOrderId: officeId });
  return officeId;
}

/**
 * The office's jobs for `lines`, matched by component (D-RW10: FleetPal's VMRS id, never words) — each line to exactly
 * one job on the work order that no other line of this order holds. Never created: a line with no such job stops
 * the write `office_job_missing` (a person adds the job in FleetPal, or edits the 360 line), two candidates stop it
 * `office_job_ambiguous`. All lines are matched before ANY is recorded, so a stop leaves the order as it was.
 */
async function claimOfficeJobs(run: WriteRun, lines: readonly number[]): Promise<void> {
  // The office's work order is read and checked again here (one more GET): no job is claimed on it unless it is,
  // right now, still this order's unit and not cancelled, whichever step reached it first.
  const workOrder = await ensureWorkOrder(run);
  const jobs = await lookup(run, () => run.fleetpal.walk("/v1/jobs/", fleetpalJobSchema, { work_order: workOrder }));
  const held = new Set(Object.values(run.order.fleetpal.jobIds));
  const claimed: Record<number, string> = {};
  for (const i of lines) {
    const stop = jobLineStop(run.order, i);
    if (stop) throw new WriteStop(stop);
    const line = run.order.jobLines[i]!;
    const candidates = jobs.filter((j) => j.component === line.componentFleetpalId && !held.has(j.id));
    if (candidates.length === 0) throw new WriteStop(`office_job_missing: line ${i + 1} — the office's work order has no unclaimed job for component ${line.componentFleetpalId}`);
    if (candidates.length > 1 || Object.values(claimed).includes(candidates[0]!.id)) {
      throw new WriteStop(`office_job_ambiguous: line ${i + 1} — ${candidates.length} jobs on the office's work order share component ${line.componentFleetpalId}`);
    }
    claimed[i] = candidates[0]!.id;
  }
  await record(run, { jobIds: claimed });
}
