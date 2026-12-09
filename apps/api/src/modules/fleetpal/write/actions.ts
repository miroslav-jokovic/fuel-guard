import type { SupabaseClient } from "@supabase/supabase-js";
import { fleetpalWriteRequestSchema, type FleetpalOrderWriteAction, type FleetpalWriteRequest } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { FleetpalClient } from "../client.js";
import { getApiKey } from "../credentials.js";
import { proveApproval, type ApprovalProof } from "./approval.js";
import { outcomeOfStop, read360, type FleetpalWriteOutcome } from "./outcome.js";
import type { BillFilePort, FleetpalWriter, RepairOrderForFleetpal, RepairOrderPort } from "./ports.js";
import { preflightFleetpalWrite } from "./preflight.js";
import {
  ensureAttachment,
  ensureCompleted,
  ensureInvoice,
  ensureJob,
  ensureJobs,
  ensurePurchaseOrder,
  ensureWorkOrder,
  type WriteRun,
} from "./steps.js";

/**
 * The `fleetpal.*` actions (REPAIR-WORKER-PLAN D-RW8, D-RW24; RW-F1): one entry point, one gate.
 *
 * ── WRITES RUN ONLY FROM AN APPROVED 360 WORK ORDER (D-RW24, BUILD brief §F) ─────────────────────
 * Every action names the 360 order and reads it here, org-scoped, before any FleetPal call. Only `approved` and
 * `in_fleetpal` pass: 0737's `repair_work_orders_approved_whole` makes both mean a person approved it (approved_by,
 * approved_at and approved_amount set), and `in_fleetpal` is the same approved order after its work order was
 * recorded — the state a resumed run finds. Everything else — a draft, one awaiting approval, rejected, cancelled,
 * completed — is refused before FleetPal is reached.
 *
 * ── ⚠ AND NOTHING IS SENT TODAY ──────────────────────────────────────────────────────────────────
 * The executor reaches the ops runner only through a registry line (MAIN's), FleetPal has not granted the key write
 * access (RB1), and no test unit exists (RB8). Until RW-F0 clears both with the owner watching each request, these
 * run against a recorder only.
 */

export interface FleetpalWriteDeps {
  admin: SupabaseClient;
  orders: RepairOrderPort;
  billFiles: BillFilePort;
  /** This org's FleetPal writer, or null when the org has no enabled key. */
  writerFor: (orgId: string) => Promise<FleetpalWriter | null>;
  now?: () => Date;
}

/** Per FleetPal request inside a write run. */
export const WRITE_REQUEST_TIMEOUT_MS = 15_000;

const OPEN_FOR_WRITES = new Set(["approved", "in_fleetpal"]);

type WriteGate =
  | { ok: true; order: RepairOrderForFleetpal; approval: Extract<ApprovalProof, { ok: true }>; request: FleetpalWriteRequest }
  | { ok: false; reason: string };

/**
 * Everything a write asks before FleetPal is reached, read-only: the request, the order and its status, the approval
 * proof (D-RW32, D-RW41) and the pre-write check (`preflight.ts`, F#3). The write and Shadow's precheck both ask
 * THIS, so Shadow can never pass an order `on` would refuse. Only the org's FleetPal key is asked after it.
 */
export async function gateFleetpalWrite(
  deps: Pick<FleetpalWriteDeps, "admin" | "orders" | "billFiles">,
  action: FleetpalOrderWriteAction,
  call: { orgId: string; request: unknown },
): Promise<WriteGate> {
  const parsed = fleetpalWriteRequestSchema.safeParse(call.request);
  if (!parsed.success) return { ok: false, reason: `bad_request: ${parsed.error.issues[0]?.message ?? "invalid"}` };
  const { repairWorkOrderId, runId, version, lineIndex } = parsed.data;
  const order = await read360("repair work order", () => deps.orders.read(call.orgId, repairWorkOrderId));
  if (!order) return { ok: false, reason: "order_not_found" };
  if (!OPEN_FOR_WRITES.has(order.status)) return { ok: false, reason: `order_not_approved: ${order.status}` };
  // D-RW32 / D-RW41: the person, the version and the permission, proved before FleetPal is reached.
  const approval = await proveApproval(deps, call.orgId, { repairWorkOrderId, runId, version });
  if (!approval.ok) return approval;
  const stop = await preflightFleetpalWrite(deps, call.orgId, order, action, lineIndex);
  if (stop) return { ok: false, reason: stop };
  return { ok: true, order, approval, request: parsed.data };
}

export async function runFleetpalWrite(
  deps: FleetpalWriteDeps,
  action: FleetpalOrderWriteAction,
  call: { orgId: string; request: unknown },
): Promise<FleetpalWriteOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  const wrote: string[] = [];
  try {
    const gate = await gateFleetpalWrite(deps, action, call);
    if (!gate.ok) return { kind: "refused", reason: gate.reason };
    const { order, approval } = gate;
    const { runId, lineIndex } = gate.request;
    const fleetpal = await deps.writerFor(call.orgId);
    if (!fleetpal) return { kind: "refused", reason: "fleetpal_not_connected" };
    const run: WriteRun = { admin: deps.admin, orgId: call.orgId, fleetpal, orders: deps.orders, billFiles: deps.billFiles, now, order, runId, wrote, ids: {} };

    // Every per-action refusal was answered by the gate; the steps below only write.
    switch (action) {
      case "fleetpal.create_work_order":
        await ensureWorkOrder(run);
        break;
      case "fleetpal.create_job":
        await ensureJob(run, lineIndex!);
        break;
      case "fleetpal.create_purchase_order":
        await ensurePurchaseOrder(run);
        break;
      case "fleetpal.create_invoice":
        await ensureInvoice(run);
        break;
      case "fleetpal.attach_invoice_file":
        await ensureAttachment(run);
        break;
      case "fleetpal.complete_work_order":
        await ensureCompleted(run);
        break;
      case "fleetpal.open_work_order":
        // D-RW24's composite, in the order a person types it today: work order, its jobs, the store's purchase
        // order, then for a bill the invoice, its file and the completion. Each step is a no-op when done.
        await ensureWorkOrder(run);
        await ensureJobs(run);
        await ensurePurchaseOrder(run);
        await ensureInvoice(run);
        await ensureAttachment(run);
        await ensureCompleted(run);
        break;
      default: {
        const never: never = action;
        return { kind: "refused", reason: `unknown_action: ${String(never)}` };
      }
    }
    return { kind: "done", ids: run.ids, wrote: [...wrote], approvedBy: approval.approvedBy, approvedVersion: approval.approvedVersion };
  } catch (e) {
    return outcomeOfStop(e, wrote, now);
  }
}

/**
 * The production writer: this org's sealed key, the ordinary client — a write attempted once, each request
 * deadlined at `WRITE_REQUEST_TIMEOUT_MS` and a read retried at most once, so one `fleetpal.open_work_order`
 * (about a dozen calls) fits the runner's `timeoutMs`. Past it the runner records `unknown` without cancelling
 * the call (`runnerRails.ts` `withTimeout`); every id is recorded as its step finishes, so the next run's
 * look-ups resume where this one got to.
 *
 * `upload` is the client's own `sendFile` (D-RW51): `POST /v1/purchase-order-invoices/{id}/attachments` takes
 * `multipart/form-data` with one required field `file` (`POInvoiceAttachmentRequest`, docs/FleetPal/Fleetpal API.json),
 * and goes through the same deadline, once-only write rule and request log as every other write.
 */
export function fleetpalWriterFor(admin: SupabaseClient, env: Env): (orgId: string) => Promise<FleetpalWriter | null> {
  return async (orgId) => {
    const credential = await getApiKey(admin, env, orgId);
    if (!credential) return null;
    return writerOfClient(new FleetpalClient({ apiKey: credential.apiKey, baseUrl: credential.baseUrl, timeoutMs: WRITE_REQUEST_TIMEOUT_MS, maxRetries: 1 }));
  };
}

export function writerOfClient(client: FleetpalClient): FleetpalWriter {
  return {
    walk: (path, schema, params) => client.walk(path, schema, params),
    get: (path, schema) => client.get(path, schema),
    send: (method, path, body, schema) => client.send(method, path, body, schema),
    upload: (path, file, schema) => client.sendFile(path, "file", file, schema),
  };
}

