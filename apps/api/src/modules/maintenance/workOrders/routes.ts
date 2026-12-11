import { Router, type Request, type Response } from "express";
import {
  APPROVE_WORK_ORDERS_PERMISSION,
  isRecordId,
  repairWorkOrderApproveSchema,
  repairWorkOrderCancelSchema,
  repairWorkOrderEditSchema,
  repairWorkOrderNoteSchema,
  repairWorkOrderRejectSchema,
  repairWorkOrderSubmitSchema,
  repairStoreSearchQuerySchema,
  repairCanWaitApproveSchema,
  type RepairCanWaitApprove,
  type RepairCanWaitListResponse,
  type RepairStoreSearchResponse,
  type RepairWorkOrderApprove,
  type RepairWorkOrderCancel,
  type RepairWorkOrderEdit,
  type RepairWorkOrderListResponse,
  type RepairWorkOrderNote,
  type RepairWorkOrderReject,
  type RepairWorkOrderSubmit,
} from "@silvicom/shared";
import { requireAuth, requireOrg, requireSection } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { requireNamedPermission } from "../../org/index.js";
import {
  cancelRepairWorkOrder,
  editRepairWorkOrder,
  isRepairWorkOrderRefusal,
  listRepairWorkOrders,
  noteRepairWorkOrder,
  rejectRepairWorkOrder,
  submitRepairWorkOrder,
  type RepairWorkOrderRefusal,
} from "./repairWorkOrders.js";
import { searchRepairStores } from "./repairStoreSearch.js";
import { approveRepairWorkOrderAndLink } from "./approveAndLink.js";
import { readOrderRunTimeline } from "./orderRuns.js";
import { approveCanWaitIssue, isCanWaitRefusal, listCanWaitIssues } from "./canWaitIssues.js";

/**
 * `/api/maintenance/repair-work-orders` — the 360 repair work orders on the Open work orders page
 * (REPAIR-WORKER-PLAN D-RW24, D-RW25, RW-W2).
 *
 * ── WHO READS, WHO DECIDES ───────────────────────────────────────────────────────────────────────────
 * Reading is the page's own gate, `maintenance: view`: whoever sees FleetPal's open work orders sees the ones
 * waiting to become them. Approving, rejecting and editing are the named permission
 * `maintenance.approve_work_orders` (D-RW25), asked in front of each act. Edit sits behind it too: changing a
 * waiting order's lines or estimate changes the figure the approver approves, so it is the approver's act,
 * not every maintenance editor's.
 *
 * Submit, cancel and note (audit W#7, MAIN's rulings 2026-12-09) sit behind the same permission: a worker's draft
 * that is not whole yet is the approver's to finish and submit, or to close; a note is the approver's record.
 *
 * ── EVERY ACT IS AUDITED ─────────────────────────────────────────────────────────────────────────────
 * `repair_work_order.approved | rejected | edited | submitted | cancelled | noted` beside 0737's own event row, which already names the
 * person; the audit log is where the office looks for "who approved this", across every kind of record.
 *
 * Mounted at `/repair-work-orders`, not under `/work-orders`: that path is FleetPal's open list
 * (`shopSummary.ts`), and these are not FleetPal's yet.
 */
export function repairWorkOrdersRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireOrg, requireSection("maintenance", "view"));
  const mayApprove = requireNamedPermission(APPROVE_WORK_ORDERS_PERMISSION);
  const adminOf = (req: Request) => getSupabaseAdmin(getAppLocals(req).env);

  const refuse = (res: Response, r: RepairWorkOrderRefusal): void => {
    const status = r.code === "not_found" ? 404 : r.code === "invalid" ? 422 : 409;
    res.status(status).json(apiError(r.code, r.message));
  };
  /** The order id from the path, or a 404 written and null: a malformed id is not a Postgres cast error. */
  const orderId = (req: Request, res: Response): string | null => {
    const id = String(req.params.id ?? "").toLowerCase();
    if (isRecordId(id)) return id;
    res.status(404).json(apiError("not_found", "Work order not found"));
    return null;
  };
  const audit = (req: Request, action: string, id: string, meta: Record<string, unknown>) =>
    writeAudit(adminOf(req), { orgId: req.auth!.orgId!, actorId: req.auth!.userId, action, entity: "repair_work_orders", entityId: id, meta });

  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const body: RepairWorkOrderListResponse = { orders: await listRepairWorkOrders(adminOf(req), req.auth!.orgId!) };
      res.json(body);
    }),
  );

  // The store picker of a draft's "Where" (W#7). The page's own gate, `maintenance: view`, as the list: it reads shop
  // names the list already shows, and changes nothing — the edit it serves is what sits behind the approver's
  // permission. So it is not one more role-gated route (`ROLE_GATED_CEILING`), and a scoped token may read it.
  router.get(
    "/stores",
    asyncHandler(async (req, res) => {
      const parsed = repairStoreSearchQuerySchema.safeParse({ q: typeof req.query.q === "string" ? req.query.q : "" });
      if (!parsed.success) {
        res.status(422).json(apiError("invalid", parsed.error.issues[0]?.message ?? "Type at least two letters"));
        return;
      }
      const body: RepairStoreSearchResponse = { stores: await searchRepairStores(adminOf(req), req.auth!.orgId!, parsed.data.q) };
      res.json(body);
    }),
  );

  // What the worker did with one order (D-RW66 (c)): read-only, on the page's own gate like the list it explains.
  router.get(
    "/:id/run",
    asyncHandler(async (req, res) => {
      const id = orderId(req, res);
      if (!id) return;
      const body = await readOrderRunTimeline(adminOf(req), req.auth!.orgId!, id);
      if (!body) {
        res.status(404).json(apiError("not_found", "No worker has run on this work order"));
        return;
      }
      res.json(body);
    }),
  );

  // "Can wait — FleetPal issue" (D-RW56): the road worker's proposed issues, on the page's own gate like the list —
  // whoever sees the queue sees what waits in it; approving is the approver's (below).
  router.get(
    "/can-wait",
    asyncHandler(async (req, res) => {
      const body: RepairCanWaitListResponse = { issues: await listCanWaitIssues(adminOf(req), req.auth!.orgId!) };
      res.json(body);
    }),
  );

  // Approving one sends it to FleetPal (lane F's executor, D-RW55): a spend decision, so the approver's permission
  // (D-RW60) in front of 0753's door, audited on the breakdown it belongs to.
  router.post(
    "/can-wait/:breakdownId/approve",
    mayApprove,
    validateBody(repairCanWaitApproveSchema),
    asyncHandler(async (req, res) => {
      const id = String(req.params.breakdownId ?? "").toLowerCase();
      if (!isRecordId(id)) {
        res.status(404).json(apiError("not_found", "Breakdown not found"));
        return;
      }
      const { version } = res.locals.body as RepairCanWaitApprove;
      const out = await approveCanWaitIssue(adminOf(req), req.auth!.orgId!, req.auth!.userId, id, version);
      if (isCanWaitRefusal(out)) {
        res.status(out.status).json(apiError(out.code, out.message));
        return;
      }
      await writeAudit(adminOf(req), {
        orgId: req.auth!.orgId!,
        actorId: req.auth!.userId,
        action: "breakdown.issue_approved",
        entity: "breakdowns",
        entityId: id,
        meta: { version: out.version },
      });
      res.json(out);
    }),
  );

  router.patch(
    "/:id",
    mayApprove,
    validateBody(repairWorkOrderEditSchema),
    asyncHandler(async (req, res) => {
      const id = orderId(req, res);
      if (!id) return;
      const edit = res.locals.body as RepairWorkOrderEdit;
      const out = await editRepairWorkOrder(adminOf(req), req.auth!.orgId!, req.auth!.userId, id, edit);
      if (isRepairWorkOrderRefusal(out)) return refuse(res, out);
      await audit(req, "repair_work_order.edited", id, { fields: Object.keys(edit).filter((k) => k !== "version"), version: out.version });
      res.json(out);
    }),
  );

  router.post(
    "/:id/approve",
    mayApprove,
    validateBody(repairWorkOrderApproveSchema),
    asyncHandler(async (req, res) => {
      const id = orderId(req, res);
      if (!id) return;
      const { version } = res.locals.body as RepairWorkOrderApprove;
      // D-RW78: an order drafted for a breakdown also records the approval on that case (`approveAndLink.ts`).
      const approved = await approveRepairWorkOrderAndLink(adminOf(req), req.auth!.orgId!, req.auth!.userId, id, version);
      if (isRepairWorkOrderRefusal(approved)) return refuse(res, approved);
      const { breakdownLinked, ...out } = approved;
      await audit(req, "repair_work_order.approved", id, { version: out.version, breakdownLinked });
      res.json(out);
    }),
  );

  router.post(
    "/:id/reject",
    mayApprove,
    validateBody(repairWorkOrderRejectSchema),
    asyncHandler(async (req, res) => {
      const id = orderId(req, res);
      if (!id) return;
      const { version, reason } = res.locals.body as RepairWorkOrderReject;
      const out = await rejectRepairWorkOrder(adminOf(req), req.auth!.orgId!, req.auth!.userId, id, version, reason);
      if (isRepairWorkOrderRefusal(out)) return refuse(res, out);
      await audit(req, "repair_work_order.rejected", id, { reason, version: out.version });
      res.json(out);
    }),
  );

  router.post(
    "/:id/submit",
    mayApprove,
    validateBody(repairWorkOrderSubmitSchema),
    asyncHandler(async (req, res) => {
      const id = orderId(req, res);
      if (!id) return;
      const { version } = res.locals.body as RepairWorkOrderSubmit;
      const out = await submitRepairWorkOrder(adminOf(req), req.auth!.orgId!, req.auth!.userId, id, version);
      if (isRepairWorkOrderRefusal(out)) return refuse(res, out);
      await audit(req, "repair_work_order.submitted", id, { version: out.version });
      res.json(out);
    }),
  );

  router.post(
    "/:id/cancel",
    mayApprove,
    validateBody(repairWorkOrderCancelSchema),
    asyncHandler(async (req, res) => {
      const id = orderId(req, res);
      if (!id) return;
      const { version, reason } = res.locals.body as RepairWorkOrderCancel;
      const out = await cancelRepairWorkOrder(adminOf(req), req.auth!.orgId!, req.auth!.userId, id, version, reason);
      if (isRepairWorkOrderRefusal(out)) return refuse(res, out);
      await audit(req, "repair_work_order.cancelled", id, { reason: reason ?? null, version: out.version });
      res.json(out);
    }),
  );

  router.post(
    "/:id/note",
    mayApprove,
    validateBody(repairWorkOrderNoteSchema),
    asyncHandler(async (req, res) => {
      const id = orderId(req, res);
      if (!id) return;
      const { version, note } = res.locals.body as RepairWorkOrderNote;
      const out = await noteRepairWorkOrder(adminOf(req), req.auth!.orgId!, req.auth!.userId, id, version, note);
      if (isRepairWorkOrderRefusal(out)) return refuse(res, out);
      // The words are in 0737's event; the audit log says that a note was left, not what it says.
      await audit(req, "repair_work_order.noted", id, { version: out.version });
      res.json(out);
    }),
  );

  return router;
}
